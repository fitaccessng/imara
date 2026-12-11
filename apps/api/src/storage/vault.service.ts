import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
  PayloadTooLargeException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, StoredFileStatus, VaultMigrationUploadStatus, VaultStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from './object-storage.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { getPlanLimitMessage, assertPlanFileSize } from '../subscriptions/plan-entitlements';
import { hashUploadInput, isUploadInput, type UploadInput, StorageService } from './storage.service';
import type {
  CreateEncryptedFileDto,
  CreateEncryptedFolderDto,
  CreateEncryptedShareDto,
  RegisterEncryptedFolderDto,
  RegisterVaultKeyDto,
  StartEncryptedUploadDto,
  StartVaultMigrationUploadDto,
} from './vault.dto';

const PART_SIZE_BYTES = 8 * 1024 * 1024;
const MAX_CIPHERTEXT_BYTES = 500 * 1024 * 1024;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class VaultService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VaultService.name);
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly objects: ObjectStorageService,
    private readonly plans: PlanCatalogueService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredUploads();
    }, 10 * 60 * 1000);
    this.cleanupTimer.unref();
    void this.cleanupExpiredUploads();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async status(userId: string) {
    const [account, files, folders] = await Promise.all([
      this.prisma.vaultAccount.findUnique({ where: { userId } }),
      this.prisma.storedFile.count({
        where: { userId, workspaceId: null, eventId: null, status: StoredFileStatus.READY },
      }),
      this.prisma.folder.count({ where: { userId, workspaceId: null } }),
    ]);
    return {
      status: account?.status ?? VaultStatus.DISABLED,
      publicKeyRegistered: Boolean(account?.publicKey),
      keyAlgorithm: account?.keyAlgorithm ?? null,
      keyVersion: account?.keyVersion ?? null,
      migrationStartedAt: account?.migrationStartedAt ?? null,
      migrationCompletedAt: account?.migrationCompletedAt ?? null,
      personalFileCount: files,
      personalFolderCount: folders,
    };
  }

  async registerKey(userId: string, dto: RegisterVaultKeyDto) {
    const existing = await this.prisma.vaultAccount.findUnique({ where: { userId } });
    if (existing && existing.status !== VaultStatus.DISABLED
      && (existing.publicKey !== dto.publicKey || existing.keyAlgorithm !== dto.algorithm
        || existing.keyVersion !== dto.keyVersion)) {
      throw new ConflictException('Vault key changes require a separately designed key-rotation flow.');
    }
    return this.prisma.vaultAccount.upsert({
      where: { userId },
      create: {
        userId,
        publicKey: dto.publicKey,
        keyAlgorithm: dto.algorithm,
        keyVersion: dto.keyVersion,
      },
      update: {
        publicKey: dto.publicKey,
        keyAlgorithm: dto.algorithm,
        keyVersion: dto.keyVersion,
      },
      select: { status: true, keyAlgorithm: true, keyVersion: true, updatedAt: true },
    });
  }

  async listEncryptedFiles(userId: string) {
    await this.requireComplete(userId);
    const files = await this.prisma.storedFile.findMany({
      where: {
        userId,
        workspaceId: null,
        eventId: null,
        encrypted: true,
        status: StoredFileStatus.READY,
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        sizeBytes: true,
        folderId: true,
        encryptedMetadata: true,
        encryptionNonce: true,
        encryptedFileKeyEnvelope: true,
        vaultMetadataVersion: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return files.map((file) => ({ ...file, sizeBytes: file.sizeBytes.toString() }));
  }

  async downloadEncryptedFile(userId: string, fileId: string) {
    await this.requireComplete(userId);
    const file = await this.prisma.storedFile.findFirst({
      where: {
        id: fileId,
        userId,
        workspaceId: null,
        eventId: null,
        encrypted: true,
        status: StoredFileStatus.READY,
      },
      select: { objectKey: true, sizeBytes: true },
    });
    if (!file) throw new NotFoundException('Encrypted file not found');
    return { ...(await this.objects.get(file.objectKey)), sizeBytes: file.sizeBytes.toString() };
  }

  async createEncryptedFile(userId: string, file: UploadInput, dto: CreateEncryptedFileDto) {
    const account = await this.requireComplete(userId);
    if (dto.keyVersion !== account.keyVersion) throw new ConflictException('The encrypted metadata key version is not current.');
    return this.storage.upload(userId, file, dto.folderId, undefined, undefined, undefined, false, {
      encryptedMetadata: dto.encryptedMetadata,
      encryptionNonce: dto.encryptionNonce,
      encryptedFileKeyEnvelope: dto.encryptedFileKeyEnvelope,
      keyVersion: dto.keyVersion,
    });
  }

  async startEncryptedUpload(userId: string, dto: StartEncryptedUploadDto) {
    const account = await this.requireComplete(userId);
    if (dto.keyVersion !== account.keyVersion) throw new ConflictException('The encrypted metadata key version is not current.');
    if (!Number.isSafeInteger(dto.sizeBytes) || dto.sizeBytes < 1 || dto.sizeBytes > MAX_CIPHERTEXT_BYTES) {
      throw new PayloadTooLargeException('Ciphertext must be between 1 byte and 500 MiB.');
    }
    if (dto.folderId) {
      const folder = await this.prisma.folder.findFirst({
        where: { id: dto.folderId, userId, workspaceId: null },
        select: { id: true },
      });
      if (!folder) throw new NotFoundException('Personal folder not found');
    }
    const subscription = await this.prisma.subscription.findUnique({ where: { userId } });
    if (!subscription) throw new NotFoundException('Subscription not found');
    const plan = await this.plans.currentPlan(subscription);
    assertPlanFileSize(plan, dto.sizeBytes);
    const sizeBytes = BigInt(dto.sizeBytes);
    const id = randomUUID();
    const objectKey = `${userId}/vault/${id}/ciphertext`;
    const session = await this.prisma.$transaction(async (tx) => {
      const currentAccount = await tx.vaultAccount.findUnique({ where: { userId }, select: { status: true, keyVersion: true } });
      if (currentAccount?.status !== VaultStatus.COMPLETE || currentAccount.keyVersion !== dto.keyVersion) {
        throw new ConflictException('Vault state changed before encrypted upload reservation.');
      }
      const current = await tx.subscription.findUnique({ where: { userId } });
      if (!current) throw new NotFoundException('Subscription not found');
      const currentPlan = await this.plans.currentPlan(current, tx);
      const entitlements = await this.plans.getEntitlements(currentPlan, tx);
      assertPlanFileSize(currentPlan, dto.sizeBytes);
      if (dto.folderId) {
        const folder = await tx.folder.findFirst({
          where: { id: dto.folderId, userId, workspaceId: null },
          select: { id: true },
        });
        if (!folder) throw new NotFoundException('Personal folder not found');
      }
      if (current.storageUsedBytes + current.storageReservedBytes + sizeBytes > entitlements.storageLimitBytes) {
        throw new PayloadTooLargeException(getPlanLimitMessage(currentPlan, 'storage'));
      }
      const reserved = await tx.subscription.updateMany({
        where: {
          id: current.id,
          storageUsedBytes: current.storageUsedBytes,
          storageReservedBytes: current.storageReservedBytes,
        },
        data: { storageReservedBytes: { increment: sizeBytes } },
      });
      if (!reserved.count) throw new ConflictException('Storage is busy. Please retry.');
      return tx.vaultMigrationUpload.create({
        data: {
          id,
          userId,
          fileId: null,
          folderId: dto.folderId ?? null,
          migration: false,
          expectedSizeBytes: sizeBytes,
          partSizeBytes: PART_SIZE_BYTES,
          objectKey,
          encryptedMetadata: dto.encryptedMetadata,
          encryptionNonce: dto.encryptionNonce,
          encryptedFileKeyEnvelope: dto.encryptedFileKeyEnvelope,
          keyVersion: dto.keyVersion,
          expiresAt: new Date(Date.now() + UPLOAD_TTL_MS),
        },
        select: { id: true, expectedSizeBytes: true, partSizeBytes: true, expiresAt: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return {
      ...session,
      expectedSizeBytes: session.expectedSizeBytes.toString(),
      partCount: Math.ceil(dto.sizeBytes / PART_SIZE_BYTES),
    };
  }

  async listEncryptedFolders(userId: string) {
    await this.requireComplete(userId);
    return this.prisma.folder.findMany({
      where: { userId, workspaceId: null },
      orderBy: [{ parentFolderId: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        parentFolderId: true,
        encryptedName: true,
        encryptionNonce: true,
        vaultMetadataVersion: true,
        createdAt: true,
      },
    });
  }

  async createEncryptedFolder(userId: string, dto: CreateEncryptedFolderDto) {
    const account = await this.requireComplete(userId);
    if (dto.keyVersion !== account.keyVersion) throw new ConflictException('The encrypted metadata key version is not current.');
    return this.prisma.$transaction(async (tx) => {
      if (dto.parentFolderId) {
        const parent = await tx.folder.findFirst({
          where: { id: dto.parentFolderId, userId, workspaceId: null },
          select: { id: true },
        });
        if (!parent) throw new NotFoundException('Parent folder not found');
      }
      const folder = await tx.folder.create({
        data: {
          userId,
          parentFolderId: dto.parentFolderId ?? null,
          name: 'encrypted folder',
          encryptedName: dto.encryptedName,
          encryptionNonce: dto.encryptionNonce,
          vaultMetadataVersion: dto.keyVersion,
        },
        select: { id: true, parentFolderId: true, updatedAt: true, createdAt: true },
      });
      await tx.vaultEncryptedFolder.create({
        data: {
          folderId: folder.id,
          userId,
          encryptedName: dto.encryptedName,
          encryptionNonce: dto.encryptionNonce,
          keyVersion: dto.keyVersion,
          sourceUpdatedAt: folder.updatedAt,
        },
      });
      return {
        id: folder.id,
        parentFolderId: folder.parentFolderId,
        encryptedName: dto.encryptedName,
        encryptionNonce: dto.encryptionNonce,
        keyVersion: dto.keyVersion,
        createdAt: folder.createdAt,
      };
    });
  }

  async startMigration(userId: string) {
    const account = await this.prisma.vaultAccount.findUnique({ where: { userId } });
    if (!account?.publicKey) throw new ConflictException('Register a vault public key before starting migration.');
    if (account.status === VaultStatus.COMPLETE) throw new ConflictException('The vault migration is already complete.');
    if (account.status === VaultStatus.MIGRATING) return this.status(userId);
    await this.prisma.vaultAccount.update({
      where: { userId },
      data: { status: VaultStatus.MIGRATING, migrationStartedAt: new Date() },
    });
    return this.status(userId);
  }

  async registerFolder(userId: string, dto: RegisterEncryptedFolderDto) {
    const account = await this.requireMigrating(userId);
    if (dto.keyVersion !== account.keyVersion) throw new ConflictException('The folder metadata key version is not current.');
    const folder = await this.prisma.folder.findFirst({
      where: { id: dto.folderId, userId, workspaceId: null },
      select: { id: true, updatedAt: true },
    });
    if (!folder) throw new NotFoundException('Personal folder not found');
    return this.prisma.vaultEncryptedFolder.upsert({
      where: { folderId: folder.id },
      create: {
        folderId: folder.id,
        userId,
        encryptedName: dto.encryptedName,
        encryptionNonce: dto.encryptionNonce,
        keyVersion: dto.keyVersion,
        sourceUpdatedAt: folder.updatedAt,
      },
      update: {
        encryptedName: dto.encryptedName,
        encryptionNonce: dto.encryptionNonce,
        keyVersion: dto.keyVersion,
        sourceUpdatedAt: folder.updatedAt,
      },
      select: { folderId: true, keyVersion: true, updatedAt: true },
    });
  }

  async startFileUpload(userId: string, dto: StartVaultMigrationUploadDto) {
    const account = await this.requireMigrating(userId);
    if (dto.keyVersion !== account.keyVersion) throw new ConflictException('The encrypted metadata key version is not current.');
    if (!Number.isSafeInteger(dto.sizeBytes) || dto.sizeBytes < 1 || dto.sizeBytes > MAX_CIPHERTEXT_BYTES) {
      throw new PayloadTooLargeException('Ciphertext must be between 1 byte and 500 MiB.');
    }
    const file = await this.prisma.storedFile.findFirst({
      where: {
        id: dto.fileId,
        userId,
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
      },
      select: { id: true, updatedAt: true, objectKey: true },
    });
    if (!file) throw new NotFoundException('Personal file not found');
    const sizeBytes = BigInt(dto.sizeBytes);
    const objectKey = `${userId}/vault-staging/${randomUUID()}/ciphertext`;
    const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS);
    const created = await this.prisma.$transaction(async (tx) => {
      const currentAccount = await tx.vaultAccount.findUnique({
        where: { userId },
        select: { status: true, keyVersion: true },
      });
      if (currentAccount?.status !== VaultStatus.MIGRATING || currentAccount.keyVersion !== dto.keyVersion) {
        throw new ConflictException('Vault migration state changed before upload reservation.');
      }
      const current = await tx.subscription.findUnique({ where: { userId } });
      if (!current) throw new NotFoundException('Subscription not found');
      const currentPlan = await this.plans.currentPlan(current, tx);
      const currentEntitlements = await this.plans.getEntitlements(currentPlan, tx);
      assertPlanFileSize(currentPlan, dto.sizeBytes);
      if (current.storageUsedBytes + current.storageReservedBytes + sizeBytes > currentEntitlements.storageLimitBytes) {
        throw new PayloadTooLargeException(getPlanLimitMessage(currentPlan, 'storage'));
      }
      const prior = await tx.vaultMigrationUpload.findUnique({
        where: { userId_fileId: { userId, fileId: file.id } },
      });
      if (prior) {
        throw new ConflictException('A migration upload already exists for this file. Cancel it before retrying.');
      }
      const reserved = await tx.subscription.updateMany({
        where: {
          id: current.id,
          storageUsedBytes: current.storageUsedBytes,
          storageReservedBytes: current.storageReservedBytes,
        },
        data: { storageReservedBytes: { increment: sizeBytes } },
      });
      if (!reserved.count) throw new ConflictException('Storage is busy. Please retry.');
      return tx.vaultMigrationUpload.create({
        data: {
          userId,
          fileId: file.id,
          sourceUpdatedAt: file.updatedAt,
          previousObjectKey: file.objectKey,
          expectedSizeBytes: sizeBytes,
          partSizeBytes: PART_SIZE_BYTES,
          objectKey,
          encryptedMetadata: dto.encryptedMetadata,
          encryptionNonce: dto.encryptionNonce,
          encryptedFileKeyEnvelope: dto.encryptedFileKeyEnvelope,
          keyVersion: dto.keyVersion,
          expiresAt,
        },
        select: { id: true, expectedSizeBytes: true, partSizeBytes: true, expiresAt: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return {
      ...created,
      expectedSizeBytes: created.expectedSizeBytes.toString(),
      partCount: Math.ceil(dto.sizeBytes / PART_SIZE_BYTES),
    };
  }

  async uploadPart(userId: string, uploadId: string, partNumber: number, file: UploadInput) {
    if (!Number.isSafeInteger(partNumber) || partNumber < 0) throw new BadRequestException('Part number is invalid.');
    if (!isUploadInput(file) || file.size < 1 || file.size > PART_SIZE_BYTES) {
      throw new BadRequestException('Ciphertext part is invalid.');
    }
    const upload = await this.prisma.vaultMigrationUpload.findFirst({ where: { id: uploadId, userId } });
    if (!upload) throw new NotFoundException('Vault upload not found');
    if (upload.status !== VaultMigrationUploadStatus.OPEN || upload.expiresAt <= new Date()) {
      throw new ConflictException('This vault upload is no longer accepting parts.');
    }
    const size = Number(upload.expectedSizeBytes);
    const partCount = Math.ceil(size / upload.partSizeBytes);
    if (partNumber >= partCount) throw new BadRequestException('Part number is outside this upload.');
    const expectedPartSize = partNumber === partCount - 1
      ? size - partNumber * upload.partSizeBytes
      : upload.partSizeBytes;
    if (file.size !== expectedPartSize) throw new BadRequestException(`Part ${partNumber} must be ${expectedPartSize} bytes.`);
    const contentHash = await hashUploadInput(file);
    const objectKey = `${userId}/vault-staging/${uploadId}/parts/${partNumber}/${randomUUID()}`;
    await this.objects.put(objectKey, file.buffer ?? file, 'application/octet-stream');
    try {
      const oldKey = await this.prisma.$transaction(async (tx) => {
        const stillOpen = await tx.vaultMigrationUpload.updateMany({
          where: {
            id: uploadId,
            userId,
            status: VaultMigrationUploadStatus.OPEN,
            expiresAt: { gt: new Date() },
          },
          data: { updatedAt: new Date() },
        });
        if (!stillOpen.count) throw new ConflictException('This vault upload is no longer accepting parts.');
        const old = await tx.vaultMigrationPart.findUnique({
          where: { uploadId_partNumber: { uploadId, partNumber } },
          select: { objectKey: true },
        });
        await tx.vaultMigrationPart.upsert({
          where: { uploadId_partNumber: { uploadId, partNumber } },
          create: {
            uploadId,
            partNumber,
            objectKey,
            sizeBytes: BigInt(file.size),
            contentHash,
          },
          update: {
            objectKey,
            sizeBytes: BigInt(file.size),
            contentHash,
          },
        });
        return old?.objectKey;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      if (oldKey) {
        try {
          await this.objects.delete(oldKey);
        } catch {
          await this.prisma.vaultCleanupArtifact.createMany({
            data: [{ userId, objectKey: oldKey }],
            skipDuplicates: true,
          });
        }
      }
    } catch (error) {
      await this.objects.delete(objectKey).catch(() => undefined);
      throw error;
    }
    return { uploadId, partNumber, sizeBytes: file.size.toString(), sha256: contentHash };
  }

  async getUpload(userId: string, uploadId: string) {
    const upload = await this.prisma.vaultMigrationUpload.findFirst({
      where: { id: uploadId, userId },
      include: { parts: { orderBy: { partNumber: 'asc' }, select: { partNumber: true, sizeBytes: true, contentHash: true } } },
    });
    if (!upload) throw new NotFoundException('Vault upload not found');
    const expectedSize = Number(upload.expectedSizeBytes);
    const partCount = Math.ceil(expectedSize / upload.partSizeBytes);
    const received = new Set(upload.parts.map((part) => part.partNumber));
    const ready = upload.status === VaultMigrationUploadStatus.READY;
    return {
      id: upload.id,
      status: upload.status,
      migration: upload.migration,
      expectedSizeBytes: upload.expectedSizeBytes.toString(),
      actualSizeBytes: upload.actualSizeBytes.toString(),
      partSizeBytes: upload.partSizeBytes,
      expiresAt: upload.expiresAt,
      fileId: upload.migration ? upload.fileId : upload.storedFileId,
      parts: upload.parts.map((part) => ({
        partNumber: part.partNumber,
        sizeBytes: part.sizeBytes.toString(),
        sha256: part.contentHash,
      })),
      missingPartNumbers: ready
        ? []
        : Array.from({ length: partCount }, (_, index) => index).filter((index) => !received.has(index)),
    };
  }

  async finalizeFileUpload(userId: string, uploadId: string) {
    const upload = await this.prisma.vaultMigrationUpload.findFirst({ where: { id: uploadId, userId } });
    if (!upload) throw new NotFoundException('Vault upload not found');
    if (upload.status === VaultMigrationUploadStatus.READY) {
      return { uploadId, status: upload.status, fileId: upload.storedFileId };
    }
    if (upload.status !== VaultMigrationUploadStatus.OPEN || upload.expiresAt <= new Date()) {
      throw new ConflictException('This vault upload has expired or is no longer open.');
    }
    const claimed = await this.prisma.vaultMigrationUpload.updateMany({
      where: { id: uploadId, userId, status: VaultMigrationUploadStatus.OPEN, expiresAt: { gt: new Date() } },
      data: { status: VaultMigrationUploadStatus.FINALIZING },
    });
    if (!claimed.count) throw new ConflictException('Vault upload state changed during finalization.');
    const parts = await this.prisma.vaultMigrationPart.findMany({
      where: { uploadId },
      orderBy: { partNumber: 'asc' },
    });
    const expectedSize = Number(upload.expectedSizeBytes);
    const partCount = Math.ceil(expectedSize / upload.partSizeBytes);
    try {
      if (parts.length !== partCount || parts.some((part, index) => part.partNumber !== index)) {
        throw new ConflictException('All ciphertext parts must be uploaded before finalization.');
      }
      const measuredSize = parts.reduce((sum, part) => sum + Number(part.sizeBytes), 0);
      if (measuredSize !== expectedSize) throw new ConflictException('Measured ciphertext length does not match the reservation.');
      const workDir = await mkdtemp(path.join(os.tmpdir(), 'imara-vault-'));
      const assembledPath = path.join(workDir, 'ciphertext.bin');
      try {
        for (let index = 0; index < parts.length; index += 1) {
          const part = parts[index];
          const stored = await this.objects.get(part.objectKey);
          await pipeline(stored.body, createWriteStream(assembledPath, { flags: index === 0 ? 'w' : 'a', mode: 0o600 }));
        }
        const info = await stat(assembledPath);
        if (!info.isFile() || info.size !== expectedSize) {
          throw new ConflictException('Assembled ciphertext length does not match the reservation.');
        }
        await this.objects.put(upload.objectKey, { path: assembledPath, size: info.size }, 'application/octet-stream');
        let fileId: string | null = null;
        if (upload.migration) {
          const finalized = await this.prisma.vaultMigrationUpload.updateMany({
            where: { id: uploadId, userId, status: VaultMigrationUploadStatus.FINALIZING },
            data: { actualSizeBytes: BigInt(info.size), status: VaultMigrationUploadStatus.READY },
          });
          if (!finalized.count) throw new ConflictException('Vault upload state changed during finalization.');
        } else {
          fileId = await this.prisma.$transaction(async (tx) => {
            const current = await tx.vaultMigrationUpload.findFirst({
              where: { id: uploadId, userId, status: VaultMigrationUploadStatus.FINALIZING, migration: false },
            });
            const currentAccount = await tx.vaultAccount.findUnique({
              where: { userId },
              select: { status: true, keyVersion: true },
            });
            if (!current || currentAccount?.status !== VaultStatus.COMPLETE
              || currentAccount.keyVersion !== current.keyVersion) {
              throw new ConflictException('Encrypted upload state changed before finalization.');
            }
            const counter = await tx.subscription.updateMany({
              where: { userId, storageReservedBytes: { gte: current.expectedSizeBytes } },
              data: {
                storageReservedBytes: { decrement: current.expectedSizeBytes },
                storageUsedBytes: { increment: BigInt(info.size) },
              },
            });
            if (!counter.count) throw new ConflictException('Storage reservation could not be reconciled.');
            const storedFile = await tx.storedFile.create({
              data: {
                userId,
                folderId: current.folderId,
                objectKey: current.objectKey,
                originalName: 'encrypted file',
                mimeType: 'application/octet-stream',
                sizeBytes: BigInt(info.size),
                status: StoredFileStatus.READY,
                uploadSource: 'STANDARD',
                quotaReserved: false,
                contentHash: null,
                category: 'OTHER',
                tags: [],
                encrypted: true,
                encryptedMetadata: current.encryptedMetadata,
                encryptionNonce: current.encryptionNonce,
                encryptedFileKeyEnvelope: current.encryptedFileKeyEnvelope,
                vaultMetadataVersion: current.keyVersion,
              },
              select: { id: true },
            });
            const finalized = await tx.vaultMigrationUpload.updateMany({
              where: { id: uploadId, userId, status: VaultMigrationUploadStatus.FINALIZING },
              data: {
                actualSizeBytes: BigInt(info.size),
                storedFileId: storedFile.id,
                status: VaultMigrationUploadStatus.READY,
              },
            });
            if (!finalized.count) throw new ConflictException('Encrypted upload state changed during finalization.');
            return storedFile.id;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        }
        await this.cleanupStagedParts(upload.id, parts).catch(() => undefined);
        return {
          uploadId,
          status: VaultMigrationUploadStatus.READY,
          actualSizeBytes: info.size.toString(),
          ...(fileId ? { fileId } : {}),
        };
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    } catch (error) {
      await this.objects.delete(upload.objectKey).catch(() => undefined);
      await this.prisma.vaultMigrationUpload.updateMany({
        where: { id: uploadId, userId, status: VaultMigrationUploadStatus.FINALIZING },
        data: { status: VaultMigrationUploadStatus.OPEN },
      });
      throw error;
    }
  }

  async cancelFileUpload(userId: string, uploadId: string) {
    const cleanup = await this.prisma.$transaction(async (tx) => {
      const [upload, account] = await Promise.all([
        tx.vaultMigrationUpload.findFirst({ where: { id: uploadId, userId } }),
        tx.vaultAccount.findUnique({ where: { userId }, select: { status: true } }),
      ]);
      if (!upload) throw new NotFoundException('Vault upload not found');
      if (upload.migration && account?.status === VaultStatus.COMPLETE) {
        throw new ConflictException('A completed vault upload cannot be cancelled.');
      }
      if (!upload.migration && upload.status === VaultMigrationUploadStatus.READY) {
        throw new ConflictException('A completed encrypted file cannot be cancelled through its upload session.');
      }
      if (upload.status === VaultMigrationUploadStatus.FINALIZING && upload.expiresAt > new Date()) {
        throw new ConflictException('The ciphertext object is currently being assembled.');
      }
      if (upload.status !== VaultMigrationUploadStatus.EXPIRED) {
        const claimed = await tx.vaultMigrationUpload.updateMany({
          where: { id: uploadId, userId, status: upload.status },
          data: { status: VaultMigrationUploadStatus.EXPIRED },
        });
        if (!claimed.count) throw new ConflictException('Vault upload state changed before cancellation.');
        const reservationStillOpen = upload.migration || upload.status !== VaultMigrationUploadStatus.READY;
        const released = reservationStillOpen ? await tx.subscription.updateMany({
          where: { userId, storageReservedBytes: { gte: upload.expectedSizeBytes } },
          data: { storageReservedBytes: { decrement: upload.expectedSizeBytes } },
        }) : { count: 1 };
        if (!released.count) throw new ConflictException('Storage reservation could not be released.');
      }
      const parts = await tx.vaultMigrationPart.findMany({
        where: { uploadId },
        select: { objectKey: true },
      });
      return { objectKey: upload.objectKey, partKeys: parts.map((part) => part.objectKey) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    await Promise.all([
      this.objects.delete(cleanup.objectKey),
      ...cleanup.partKeys.map((key) => this.objects.delete(key)),
    ]);
    await this.prisma.vaultMigrationUpload.deleteMany({ where: { id: uploadId, userId, status: VaultMigrationUploadStatus.EXPIRED } });
    return { id: uploadId, cancelled: true };
  }

  async completeMigration(userId: string) {
    await this.requireMigrating(userId);
    const cutover = await this.prisma.$transaction(async (tx) => {
      const currentAccount = await tx.vaultAccount.findUnique({ where: { userId }, select: { status: true } });
      if (currentAccount?.status !== VaultStatus.MIGRATING) {
        throw new ConflictException('Vault migration state changed before cutover.');
      }
      const [files, folders, uploads, encryptedFolders, incompleteFiles, backupSessions] = await Promise.all([
        tx.storedFile.findMany({
          where: { userId, workspaceId: null, eventId: null, status: StoredFileStatus.READY },
          select: { id: true, objectKey: true, sizeBytes: true, updatedAt: true },
        }),
        tx.folder.findMany({
          where: { userId, workspaceId: null },
          select: { id: true, updatedAt: true },
        }),
        tx.vaultMigrationUpload.findMany({
          where: { userId, migration: true, status: VaultMigrationUploadStatus.READY },
          select: {
            id: true,
            fileId: true,
            objectKey: true,
            expectedSizeBytes: true,
            actualSizeBytes: true,
            previousObjectKey: true,
            sourceUpdatedAt: true,
            encryptedMetadata: true,
            encryptionNonce: true,
            encryptedFileKeyEnvelope: true,
            keyVersion: true,
          },
        }),
        tx.vaultEncryptedFolder.findMany({
          where: { userId },
          select: {
            folderId: true,
            encryptedName: true,
            encryptionNonce: true,
            keyVersion: true,
            sourceUpdatedAt: true,
          },
        }),
        tx.storedFile.count({
          where: {
            userId,
            workspaceId: null,
            eventId: null,
            status: { in: [StoredFileStatus.UPLOADING, StoredFileStatus.DELETING] },
          },
        }),
        tx.deviceBackupUploadSession.findMany({
          where: { userId },
          select: {
            id: true,
            objectKey: true,
            storedFileId: true,
            status: true,
            parts: { select: { objectKey: true } },
            artifacts: { select: { objectKey: true } },
          },
        }),
      ]);
      const encryptedFileIds = new Set(uploads.map((upload) => upload.fileId));
      const sourceFolders = new Map(folders.map((folder) => [folder.id, folder]));
      if (incompleteFiles > 0
        || files.length !== uploads.length
        || files.some((file) => !uploads.some((upload) => upload.fileId === file.id))
        || folders.length !== encryptedFolders.length
        || folders.some((folder) => !encryptedFolders.some((encrypted) => encrypted.folderId === folder.id))
        || uploads.some((upload) => upload.actualSizeBytes !== upload.expectedSizeBytes)
        || backupSessions.some((session) => session.status !== 'COMPLETED'
          || !session.storedFileId
          || !encryptedFileIds.has(session.storedFileId))) {
        throw new ConflictException('Every personal file and folder must have a complete encrypted replacement before cutover.');
      }

      const oldUsedBytes = files.reduce((total, file) => total + file.sizeBytes, 0n);
      const actualCiphertextBytes = uploads.reduce((total, upload) => total + upload.actualSizeBytes, 0n);
      const reservedBytes = uploads.reduce((total, upload) => total + upload.expectedSizeBytes, 0n);
      const now = new Date();
      const subscription = await tx.subscription.findUnique({ where: { userId } });
      if (!subscription || subscription.storageUsedBytes < oldUsedBytes
        || subscription.storageReservedBytes < reservedBytes) {
        throw new ConflictException('Storage counters cannot be reconciled safely.');
      }
      const plan = await this.plans.currentPlan(subscription, tx);
      const entitlements = await this.plans.getEntitlements(plan, tx);
      const targetUsedBytes = subscription.storageUsedBytes - oldUsedBytes + actualCiphertextBytes;
      const remainingReservations = subscription.storageReservedBytes - reservedBytes;
      if (targetUsedBytes + remainingReservations > entitlements.storageLimitBytes) {
        throw new PayloadTooLargeException(getPlanLimitMessage(plan, 'storage'));
      }
      for (const upload of uploads) {
        if (!upload.fileId || !upload.sourceUpdatedAt) {
          throw new ConflictException('A personal file replacement is missing its source record.');
        }
        const source = files.find((file) => file.id === upload.fileId);
        if (!source || source.updatedAt.getTime() !== upload.sourceUpdatedAt.getTime()) {
          throw new ConflictException('A personal file changed while its encrypted replacement was being prepared.');
        }
        const updated = await tx.storedFile.updateMany({
          where: {
            id: upload.fileId,
            userId,
            workspaceId: null,
            eventId: null,
            status: StoredFileStatus.READY,
            updatedAt: upload.sourceUpdatedAt,
          },
          data: {
            objectKey: upload.objectKey,
            sizeBytes: upload.actualSizeBytes,
            originalName: 'encrypted file',
            mimeType: 'application/octet-stream',
            ocrText: null,
            contentHash: null,
            category: 'OTHER',
            tags: [],
            encrypted: true,
            encryptedMetadata: upload.encryptedMetadata,
            encryptionNonce: upload.encryptionNonce,
            encryptedFileKeyEnvelope: upload.encryptedFileKeyEnvelope,
            vaultMetadataVersion: upload.keyVersion,
            expiryDate: null,
            isFavorite: false,
            initialContentDraft: false,
          },
        });
        if (!updated.count) throw new ConflictException('A personal file changed during vault cutover.');
        await tx.publicFileShare.updateMany({
          where: { fileId: upload.fileId, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      for (const encrypted of encryptedFolders) {
        const sourceFolder = sourceFolders.get(encrypted.folderId);
        if (!sourceFolder || sourceFolder.updatedAt.getTime() !== encrypted.sourceUpdatedAt.getTime()) {
          throw new ConflictException('A personal folder changed while its encrypted replacement was being prepared.');
        }
        const updated = await tx.folder.updateMany({
          where: { id: encrypted.folderId, userId, workspaceId: null, updatedAt: encrypted.sourceUpdatedAt },
          data: {
            name: 'encrypted folder',
            encryptedName: encrypted.encryptedName,
            encryptionNonce: encrypted.encryptionNonce,
            vaultMetadataVersion: encrypted.keyVersion,
          },
        });
        if (!updated.count) throw new ConflictException('A personal folder changed during vault cutover.');
      }
      const backupSessionIds: string[] = [];
      for (const session of backupSessions) {
        const replacement = uploads.find((upload) => upload.fileId === session.storedFileId);
        if (!replacement) throw new ConflictException('A completed device backup has no encrypted file replacement.');
        const updated = await tx.deviceBackupUploadSession.updateMany({
          where: { id: session.id, userId, status: 'COMPLETED' },
          data: {
            objectKey: replacement.objectKey,
            originalName: 'encrypted backup',
            mimeType: 'application/octet-stream',
            sizeBytes: replacement.actualSizeBytes,
            sha256: '0'.repeat(64),
            idempotencyKey: null,
          },
        });
        if (!updated.count) throw new ConflictException('A device-backup record changed during vault cutover.');
        const objectKeys = [...session.parts, ...session.artifacts]
          .map(({ objectKey }) => objectKey);
        if (objectKeys.length) {
          await tx.vaultCleanupArtifact.createMany({
            data: [...new Set(objectKeys)].map((objectKey) => ({ userId, objectKey })),
            skipDuplicates: true,
          });
        }
        backupSessionIds.push(session.id);
      }
      if (backupSessionIds.length) {
        await Promise.all([
          tx.deviceBackupUploadPart.deleteMany({ where: { sessionId: { in: backupSessionIds } } }),
          tx.deviceBackupUploadArtifact.deleteMany({ where: { sessionId: { in: backupSessionIds } } }),
        ]);
      }
      await tx.fileRequest.updateMany({
        where: { creatorUserId: userId, revokedAt: null },
        data: {
          title: 'Encrypted file request',
          message: null,
          revokedAt: now,
        },
      });
      const counter = await tx.subscription.updateMany({
        where: {
          userId,
          storageUsedBytes: { gte: oldUsedBytes },
          storageReservedBytes: { gte: reservedBytes },
        },
        data: {
          storageUsedBytes: { decrement: oldUsedBytes },
          storageReservedBytes: { decrement: reservedBytes },
        },
      });
      if (!counter.count) throw new ConflictException('Storage counters changed during vault cutover.');
      await tx.subscription.update({
        where: { userId },
        data: { storageUsedBytes: { increment: actualCiphertextBytes } },
      });
      const completed = await tx.vaultAccount.updateMany({
        where: { userId, status: VaultStatus.MIGRATING },
        data: { status: VaultStatus.COMPLETE, migrationCompletedAt: now },
      });
      if (!completed.count) throw new ConflictException('Vault migration state changed during cutover.');
      return { files, folders, uploads };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    const { files, folders, uploads } = cutover;

    // Object storage cannot participate in the database transaction. Keep each
    // old key tracked until deletion succeeds so cleanup can be retried safely.
    const cleanupResults = await Promise.all(uploads.map(async (upload) => {
      const oldKey = upload.previousObjectKey;
      if (!oldKey) return true;
      try {
        await this.objects.delete(oldKey);
        await this.prisma.vaultMigrationUpload.updateMany({
          where: { id: upload.id, userId },
          data: { previousObjectKey: null },
        });
        return true;
      } catch {
        return false;
      }
    }));
    const cleanupArtifacts = await this.cleanupBackupArtifacts(userId);
    return {
      status: VaultStatus.COMPLETE,
      migratedFiles: files.length,
      migratedFolders: folders.length,
      plaintextObjectCleanupPending: cleanupResults.filter((success) => !success).length + cleanupArtifacts.pending,
    };
  }

  async retryPlaintextObjectCleanup(userId: string) {
    await this.requireComplete(userId);
    const artifacts = await this.prisma.vaultMigrationUpload.findMany({
      where: { userId, previousObjectKey: { not: null } },
      select: { id: true, previousObjectKey: true },
      take: 100,
    });
    let removed = 0;
    for (const artifact of artifacts) {
      if (!artifact.previousObjectKey) continue;
      try {
        await this.objects.delete(artifact.previousObjectKey);
        await this.prisma.vaultMigrationUpload.updateMany({
          where: { id: artifact.id, userId, previousObjectKey: artifact.previousObjectKey },
          data: { previousObjectKey: null },
        });
        removed += 1;
      } catch {
        // Keep the key tracked for the next retry.
      }
    }
    const readyUploads = await this.prisma.vaultMigrationUpload.findMany({
      where: { userId, status: VaultMigrationUploadStatus.READY },
      include: { parts: true },
      take: 100,
    });
    for (const upload of readyUploads) {
      await this.cleanupStagedParts(upload.id, upload.parts).catch(() => undefined);
    }
    const cleanupArtifacts = await this.cleanupBackupArtifacts(userId);
    const pending = await this.prisma.vaultMigrationUpload.count({
      where: { userId, previousObjectKey: { not: null } },
    });
    const retainedParts = await this.prisma.vaultMigrationPart.count({
      where: { upload: { userId, status: VaultMigrationUploadStatus.READY } },
    });
    return {
      removed,
      pending,
      pendingBackupArtifacts: cleanupArtifacts.pending,
      retainedCiphertextParts: retainedParts,
    };
  }

  private async cleanupBackupArtifacts(userId: string) {
    const artifacts = await this.prisma.vaultCleanupArtifact.findMany({
      where: { userId },
      select: { id: true, objectKey: true },
      take: 100,
    });
    let removed = 0;
    for (const artifact of artifacts) {
      try {
        await this.objects.delete(artifact.objectKey);
        await this.prisma.vaultCleanupArtifact.deleteMany({ where: { id: artifact.id, userId } });
        removed += 1;
      } catch {
        // Keep failed object deletions tracked for a later retry.
      }
    }
    const pending = await this.prisma.vaultCleanupArtifact.count({ where: { userId } });
    return { removed, pending };
  }

  private async cleanupStagedParts(
    uploadId: string,
    parts: Array<{ partNumber: number; objectKey: string }>,
  ) {
    for (const part of parts) {
      await this.objects.delete(part.objectKey);
      await this.prisma.vaultMigrationPart.deleteMany({
        where: { uploadId, partNumber: part.partNumber, objectKey: part.objectKey },
      });
    }
  }

  private async cleanupExpiredUploads() {
    try {
      const expired = await this.prisma.vaultMigrationUpload.findMany({
        where: {
          status: { in: [VaultMigrationUploadStatus.OPEN, VaultMigrationUploadStatus.FINALIZING] },
          expiresAt: { lte: new Date() },
        },
        select: { id: true, userId: true },
        take: 100,
      });
      for (const upload of expired) {
        await this.cancelFileUpload(upload.userId, upload.id).catch(() => undefined);
      }
    } catch {
      this.logger.warn('Vault migration upload cleanup is temporarily unavailable.');
    }
  }

  async createEncryptedShare(userId: string, fileId: string, dto: CreateEncryptedShareDto) {
    const account = await this.prisma.vaultAccount.findUnique({ where: { userId } });
    if (account?.status !== VaultStatus.COMPLETE) throw new ConflictException('The vault is not complete.');
    const file = await this.prisma.storedFile.findFirst({
      where: { id: fileId, userId, workspaceId: null, eventId: null, encrypted: true, status: StoredFileStatus.READY, deletedAt: null },
      select: { id: true },
    });
    if (!file) throw new NotFoundException('Encrypted file not found');
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const share = await this.prisma.publicFileShare.create({
      data: { fileId, tokenHash, encryptedKeyEnvelope: dto.encryptedKeyEnvelope },
      select: { id: true, createdAt: true },
    });
    return { id: share.id, token, createdAt: share.createdAt };
  }

  async registerEncryptedRequestUploadContract(_token: string, _metadata: unknown): Promise<never> {
    // Public uploads need a dedicated authenticated ciphertext ingestion flow.
    // Until that flow is available, fail closed instead of storing caller-declared
    // ciphertext as if it had been verified by this API.
    throw new ForbiddenException('Encrypted public file-request uploads are not enabled yet.');
  }

  private async requireMigrating(userId: string) {
    const account = await this.prisma.vaultAccount.findUnique({ where: { userId } });
    if (!account || account.status !== VaultStatus.MIGRATING) {
      throw new ConflictException('Start an active vault migration before registering encrypted records.');
    }
    return account;
  }

  private async requireComplete(userId: string) {
    const account = await this.prisma.vaultAccount.findUnique({ where: { userId } });
    if (!account || account.status !== VaultStatus.COMPLETE || !account.publicKey) {
      throw new ConflictException('Complete vault migration before using encrypted vault APIs.');
    }
    return account;
  }
}
