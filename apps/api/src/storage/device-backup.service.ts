import { randomUUID, createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma, StoredFileStatus, DeviceBackupUploadStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { assertPlanFileSize, getPlanLimitMessage } from '../subscriptions/plan-entitlements';
import { ObjectStorageService } from './object-storage.service';
import { getMaxUploadBytes, hashUploadInput, isUploadInput, type UploadInput } from './storage.service';
import type { CreateDeviceBackupUploadDto } from './device-backup.dto';

const PART_SIZE_BYTES = 8 * 1024 * 1024;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 100;

@Injectable()
export class DeviceBackupService {
  private readonly logger = new Logger(DeviceBackupService.name);
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly objects: ObjectStorageService,
    private readonly plans: PlanCatalogueService,
  ) {}

  onModuleInit(): void {
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredUploads().catch(() => this.logger.error('Device-backup upload cleanup failed.'));
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
    void this.cleanupExpiredUploads().catch(() => this.logger.error('Device-backup upload cleanup failed.'));
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async checkHash(userId: string, hash: string): Promise<{ exists: boolean }> {
    await this.cleanupExpiredUploads();
    const file = await this.prisma.storedFile.findFirst({
      where: {
        userId,
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
        contentHash: hash.toLowerCase(),
      },
      select: { id: true },
    });
    return { exists: Boolean(file) };
  }

  async createUpload(userId: string, dto: CreateDeviceBackupUploadDto) {
    await this.cleanupExpiredUploads();
    if (!Number.isSafeInteger(dto.sizeBytes) || dto.sizeBytes < 0 || dto.sizeBytes > getMaxUploadBytes()) {
      throw new PayloadTooLargeException(`Files must be between 0 and ${getMaxUploadBytes()} bytes.`);
    }
    const name = this.safeName(dto.name);
    const mimeType = dto.mimeType.trim().toLowerCase();
    if (
      mimeType.length > 255
      || !/^[!#$&'^_.`|~0-9a-z+-]+\/[!#$&'^_.`|~0-9a-z+-]+$/.test(mimeType)
    ) {
      throw new BadRequestException('The MIME type is invalid.');
    }
    const sha256 = dto.sha256.toLowerCase();

    if (dto.idempotencyKey) {
      const existing = await this.prisma.deviceBackupUploadSession.findFirst({
        where: { userId, idempotencyKey: dto.idempotencyKey },
      });
      if (existing) {
        const isExpired = existing.status === DeviceBackupUploadStatus.EXPIRED
          || (existing.status !== DeviceBackupUploadStatus.COMPLETED && existing.expiresAt <= new Date());
        if (!isExpired) {
          this.assertIdempotencyMatch(existing, name, mimeType, BigInt(dto.sizeBytes), sha256);
          return this.sessionResponse(existing);
        }
      }
    }

    const subscription = await this.prisma.subscription.findUnique({ where: { userId } });
    if (!subscription) throw new NotFoundException('Subscription not found');
    const sizeBytes = BigInt(dto.sizeBytes);
    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + UPLOAD_TTL_MS);
    const objectKey = `${userId}/device-backup/${sessionId}/file`;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const session = await this.prisma.$transaction(async (tx) => {
          if (dto.idempotencyKey) {
            const existing = await tx.deviceBackupUploadSession.findFirst({
              where: { userId, idempotencyKey: dto.idempotencyKey },
            });
            if (existing) {
              const isExpired = existing.status === DeviceBackupUploadStatus.EXPIRED
                || (
                  existing.status !== DeviceBackupUploadStatus.COMPLETED
                  && existing.expiresAt <= new Date()
                );
              if (!isExpired) {
                this.assertIdempotencyMatch(existing, name, mimeType, sizeBytes, sha256);
                return existing;
              }

              if (existing.status === DeviceBackupUploadStatus.EXPIRED) {
                const retired = await tx.deviceBackupUploadSession.updateMany({
                  where: {
                    id: existing.id,
                    userId,
                    idempotencyKey: dto.idempotencyKey,
                    status: DeviceBackupUploadStatus.EXPIRED,
                  },
                  data: { idempotencyKey: null },
                });
                if (!retired.count) throw new Error('DEVICE_BACKUP_IDEMPOTENCY_RACE');
              } else {
                const retired = await tx.deviceBackupUploadSession.updateMany({
                  where: {
                    id: existing.id,
                    userId,
                    idempotencyKey: dto.idempotencyKey,
                    status: { in: [DeviceBackupUploadStatus.OPEN, DeviceBackupUploadStatus.FINALIZING] },
                    expiresAt: { lte: new Date() },
                  },
                  data: {
                    status: DeviceBackupUploadStatus.EXPIRED,
                    idempotencyKey: null,
                  },
                });
                if (!retired.count) throw new Error('DEVICE_BACKUP_IDEMPOTENCY_RACE');
                const released = await tx.subscription.updateMany({
                  where: { userId, storageReservedBytes: { gte: existing.sizeBytes } },
                  data: { storageReservedBytes: { decrement: existing.sizeBytes } },
                });
                if (!released.count) throw new Error('Device-backup reservation could not be released');
              }
            }
          }

          const current = await tx.subscription.findUnique({ where: { userId } });
          if (!current) throw new NotFoundException('Subscription not found');
          const currentPlan = await this.plans.currentPlan(current, tx);
          assertPlanFileSize(currentPlan, dto.sizeBytes);
          const entitlements = await this.plans.getEntitlements(currentPlan, tx);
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
          if (!reserved.count) throw new Error('DEVICE_BACKUP_RESERVATION_RACE');
          return tx.deviceBackupUploadSession.create({
            data: {
              id: sessionId,
              userId,
              idempotencyKey: dto.idempotencyKey,
              originalName: name,
              mimeType,
              sizeBytes,
              sha256,
              partSizeBytes: PART_SIZE_BYTES,
              objectKey,
              expiresAt,
            },
          });
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        return this.sessionResponse(session);
      } catch (error) {
        if (error instanceof Error && error.message === 'DEVICE_BACKUP_RESERVATION_RACE') continue;
        if (error instanceof Error && error.message === 'DEVICE_BACKUP_IDEMPOTENCY_RACE') continue;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') continue;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && dto.idempotencyKey) {
          const concurrent = await this.prisma.deviceBackupUploadSession.findFirst({
            where: { userId, idempotencyKey: dto.idempotencyKey },
          });
          if (concurrent) {
            const isExpired = concurrent.status === DeviceBackupUploadStatus.EXPIRED
              || (
                concurrent.status !== DeviceBackupUploadStatus.COMPLETED
                && concurrent.expiresAt <= new Date()
              );
            if (isExpired) continue;
            if (this.idempotencyMatches(concurrent, name, mimeType, sizeBytes, sha256)) {
              return this.sessionResponse(concurrent);
            }
            throw new ConflictException('This idempotency key was already used for a different upload.');
          }
        }
        throw error;
      }
    }
    throw new ConflictException('Storage is busy. Please retry the upload.');
  }

  async getUpload(userId: string, sessionId: string) {
    await this.cleanupExpiredUploads();
    const session = await this.getOwnedSession(userId, sessionId);
    this.assertNotExpired(session);
    if (session.status === DeviceBackupUploadStatus.COMPLETED) {
      const file = await this.getCompletedFile(userId, session.storedFileId);
      return {
        ...this.sessionResponse(session),
        parts: [],
        missingPartNumbers: [],
        file: this.fileResponse(file),
      };
    }
    const parts = await this.prisma.deviceBackupUploadPart.findMany({
      where: { sessionId },
      orderBy: { partNumber: 'asc' },
      select: { partNumber: true, sizeBytes: true, contentHash: true },
    });
    const partCount = this.partCount(session.sizeBytes, session.partSizeBytes);
    const received = new Set(parts.map((part) => part.partNumber));
    return {
      ...this.sessionResponse(session),
      parts: parts.map((part) => ({
        partNumber: part.partNumber,
        sizeBytes: part.sizeBytes.toString(),
        sha256: part.contentHash,
      })),
      missingPartNumbers: Array.from({ length: partCount }, (_, index) => index)
        .filter((index) => !received.has(index)),
    };
  }

  async uploadPart(userId: string, sessionId: string, partNumber: number, file: UploadInput) {
    if (!Number.isSafeInteger(partNumber) || partNumber < 0) throw new BadRequestException('The part number is invalid.');
    if (!isUploadInput(file) || file.size < 1) throw new BadRequestException('The uploaded part is invalid.');
    const session = await this.getOwnedSession(userId, sessionId);
    this.assertNotExpired(session);
    if (session.status !== DeviceBackupUploadStatus.OPEN) {
      throw new ConflictException('This upload session is no longer accepting parts.');
    }
    const partCount = this.partCount(session.sizeBytes, session.partSizeBytes);
    if (partNumber >= partCount) throw new BadRequestException('The part number is outside this upload.');
    const expectedSize = partNumber === partCount - 1
      ? Number(session.sizeBytes) - partNumber * session.partSizeBytes
      : session.partSizeBytes;
    if (file.size !== expectedSize) throw new BadRequestException(`Part ${partNumber} must be ${expectedSize} bytes.`);

    const contentHash = await hashUploadInput(file);
    const objectKey = `${userId}/device-backup/${session.id}/parts/${randomUUID()}`;
    let artifactTracked = false;
    try {
      await this.prisma.deviceBackupUploadArtifact.create({
        data: { sessionId: session.id, objectKey },
      });
      artifactTracked = true;
      await this.objects.put(objectKey, file.buffer ?? file, 'application/octet-stream');
      const oldPart = await this.prisma.$transaction(async (tx) => {
        const stillOpen = await tx.deviceBackupUploadSession.updateMany({
          where: {
            id: session.id,
            userId,
            status: DeviceBackupUploadStatus.OPEN,
            expiresAt: { gt: new Date() },
          },
          data: { updatedAt: new Date() },
        });
        if (!stillOpen.count) throw new ConflictException('This upload session is no longer accepting parts.');
        const previous = await tx.deviceBackupUploadPart.findUnique({
          where: { sessionId_partNumber: { sessionId, partNumber } },
          select: { objectKey: true },
        });
        await tx.deviceBackupUploadPart.upsert({
          where: { sessionId_partNumber: { sessionId, partNumber } },
          create: { sessionId, partNumber, objectKey, sizeBytes: BigInt(file.size), contentHash },
          update: { objectKey, sizeBytes: BigInt(file.size), contentHash },
        });
        return previous?.objectKey;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      if (oldPart && oldPart !== objectKey) {
        try {
          await this.objects.delete(oldPart);
        } catch {
          this.logger.warn(`Could not remove a replaced device-backup part for session ${session.id}.`);
        }
      }
    } catch (error) {
      try {
        await this.objects.delete(objectKey);
        if (artifactTracked) {
          await this.prisma.deviceBackupUploadArtifact.deleteMany({ where: { objectKey } });
        }
      } catch {
        this.logger.warn(`Could not remove an unreferenced device-backup part for session ${session.id}; cleanup will retry.`);
        if (artifactTracked) await this.requeueArtifactCleanup(session.id, objectKey);
      }
      throw error;
    }
    return { partNumber, sizeBytes: String(file.size), sha256: contentHash };
  }

  async completeUpload(userId: string, sessionId: string) {
    await this.cleanupExpiredUploads();
    let session = await this.getOwnedSession(userId, sessionId);
    if (session.status === DeviceBackupUploadStatus.COMPLETED) {
      const file = await this.getCompletedFile(userId, session.storedFileId);
      return this.fileResponse(file);
    }
    this.assertNotExpired(session);
    if (session.status === DeviceBackupUploadStatus.OPEN) {
      await this.prisma.deviceBackupUploadSession.updateMany({
        where: {
          id: session.id,
          userId,
          status: DeviceBackupUploadStatus.OPEN,
          expiresAt: { gt: new Date() },
        },
        data: { status: DeviceBackupUploadStatus.FINALIZING },
      });
      session = await this.getOwnedSession(userId, sessionId);
    }
    if (session.status !== DeviceBackupUploadStatus.FINALIZING) {
      throw new ConflictException('This upload session cannot be completed.');
    }

    const parts = await this.prisma.deviceBackupUploadPart.findMany({
      where: { sessionId },
      orderBy: { partNumber: 'asc' },
    });
    const partCount = this.partCount(session.sizeBytes, session.partSizeBytes);
    if (parts.length !== partCount || parts.some((part, index) => part.partNumber !== index)) {
      await this.reopenFinalizingUpload(session);
      throw new ConflictException('One or more upload parts are missing.');
    }
    for (let index = 0; index < parts.length; index += 1) {
      const expected = index === parts.length - 1
        ? Number(session.sizeBytes) - index * session.partSizeBytes
        : session.partSizeBytes;
      if (parts[index].sizeBytes !== BigInt(expected)) {
        await this.reopenFinalizingUpload(session);
        throw new ConflictException(`Upload part ${index} has an invalid size.`);
      }
    }

    const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'imara-device-backup-'));
    const assembledPath = path.join(temporaryDirectory, 'assembled.upload');
    try {
      const hash = createHash('sha256');
      let actualSize = 0;
      const service = this.objects;
      const backupService = this;
      await pipeline(
        (async function* () {
          for (const part of parts) {
            const stored = await service.get(part.objectKey);
            let partActualSize = 0;
            const expectedPartSize = part.partNumber === parts.length - 1
              ? Number(session.sizeBytes) - part.partNumber * session.partSizeBytes
              : session.partSizeBytes;
            for await (const value of stored.body) {
              const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
              partActualSize += chunk.length;
              if (partActualSize > expectedPartSize) {
                await backupService.reopenFinalizingUpload(session);
                throw new ConflictException(`Upload part ${part.partNumber} has an invalid size.`);
              }
              actualSize += chunk.length;
              hash.update(chunk);
              yield chunk;
            }
            if (partActualSize !== expectedPartSize) {
              await backupService.reopenFinalizingUpload(session);
              throw new ConflictException(`Upload part ${part.partNumber} has an invalid size.`);
            }
          }
        })(),
        createWriteStream(assembledPath, { mode: 0o600 }),
      );
      if (actualSize !== Number(session.sizeBytes)) {
        throw new BadRequestException('The assembled upload size does not match the manifest.');
      }
      if (hash.digest('hex') !== session.sha256) {
        throw new BadRequestException('The completed upload does not match its SHA-256 manifest.');
      }

      await this.prisma.deviceBackupUploadArtifact.upsert({
        where: { objectKey: session.objectKey },
        create: { sessionId: session.id, objectKey: session.objectKey },
        update: {},
      });
      const finalHash = await this.objects.putAndHash(
        session.objectKey,
        { path: assembledPath, size: actualSize },
        session.mimeType,
        { allowEmpty: true },
      );
      if (finalHash !== session.sha256) {
        throw new BadRequestException('The completed upload does not match its SHA-256 manifest.');
      }

      let finalizedFile: {
        id: string;
        originalName: string;
        mimeType: string;
        sizeBytes: bigint;
        folderId: string | null;
        createdAt: Date;
        initialContentDraft: boolean;
      } | undefined;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          finalizedFile = await this.prisma.$transaction(async (tx) => {
            const current = await tx.deviceBackupUploadSession.findFirst({
              where: {
                id: session.id,
                userId,
                status: DeviceBackupUploadStatus.FINALIZING,
                expiresAt: { gt: new Date() },
              },
            });
            if (!current) throw new ConflictException('Upload reservation expired; start another upload.');
            const subscription = await tx.subscription.updateMany({
              where: { userId, storageReservedBytes: { gte: current.sizeBytes } },
              data: {
                storageReservedBytes: { decrement: current.sizeBytes },
                storageUsedBytes: { increment: current.sizeBytes },
              },
            });
            if (!subscription.count) throw new ConflictException('Upload storage reservation is no longer available.');
            const file = await tx.storedFile.create({
              data: {
                userId,
                workspaceId: null,
                eventId: null,
                objectKey: current.objectKey,
                originalName: current.originalName,
                mimeType: current.mimeType,
                sizeBytes: current.sizeBytes,
                status: StoredFileStatus.READY,
                uploadSource: 'STANDARD',
                quotaReserved: false,
                contentHash: current.sha256,
              },
              select: {
                id: true,
                originalName: true,
                mimeType: true,
                sizeBytes: true,
                folderId: true,
                createdAt: true,
                initialContentDraft: true,
              },
            });
            const marked = await tx.deviceBackupUploadSession.updateMany({
              where: { id: current.id, userId, status: DeviceBackupUploadStatus.FINALIZING },
              data: { status: DeviceBackupUploadStatus.COMPLETED, storedFileId: file.id },
            });
            if (!marked.count) throw new ConflictException('Upload completion raced with another request.');
            await tx.deviceBackupUploadArtifact.deleteMany({
              where: { sessionId: current.id, objectKey: current.objectKey },
            });
            return file;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
          break;
        } catch (error) {
          const current = await this.getOwnedSession(userId, sessionId);
          if (current.status === DeviceBackupUploadStatus.COMPLETED) {
            const existing = await this.getCompletedFile(userId, current.storedFileId);
            return this.fileResponse(existing);
          }
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') {
            if (attempt < 2) continue;
            throw new ConflictException('Storage is busy. Please retry the upload.');
          }
          throw error;
        }
      }
      if (!finalizedFile) throw new ConflictException('Storage is busy. Please retry the upload.');

      await this.removePartsBestEffort(session);
      return this.fileResponse(finalizedFile);
    } catch (error) {
      if (error instanceof BadRequestException) {
        await this.expireSession(session);
        await this.removeExpiredArtifacts(session).catch(() => {
          this.logger.warn(`Could not clean invalid device-backup upload ${session.id}.`);
        });
      } else {
        // Expiration can race a slow object-store write. Once expired, this
        // session can never complete; retry deletion if cleanup ran before the
        // write became visible in the object store.
        const current = await this.getOwnedSession(userId, sessionId).catch(() => null);
        if (current?.status === DeviceBackupUploadStatus.EXPIRED) {
          try {
            await this.objects.delete(session.objectKey);
          } catch {
            this.logger.warn(`Could not remove expired device-backup object for session ${session.id}.`);
            await this.requeueArtifactCleanup(session.id, session.objectKey);
          }
        }
      }
      throw error;
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  async cancelUpload(userId: string, sessionId: string): Promise<{ status: 'EXPIRED' }> {
    let session = await this.getOwnedSession(userId, sessionId);
    if (session.status === DeviceBackupUploadStatus.COMPLETED) {
      throw new ConflictException('A completed backup upload cannot be cancelled.');
    }
    await this.expireSession(session);
    session = await this.getOwnedSession(userId, sessionId);
    if (session.status === DeviceBackupUploadStatus.COMPLETED) {
      throw new ConflictException('A completed backup upload cannot be cancelled.');
    }
    if (session.status === DeviceBackupUploadStatus.EXPIRED) {
      await this.removeExpiredArtifacts(session);
    }
    return { status: DeviceBackupUploadStatus.EXPIRED };
  }

  async cleanupExpiredUploads(): Promise<void> {
    const now = new Date();
    const expired = await this.prisma.deviceBackupUploadSession.findMany({
      where: {
        status: { in: [DeviceBackupUploadStatus.OPEN, DeviceBackupUploadStatus.FINALIZING] },
        expiresAt: { lte: now },
      },
      take: CLEANUP_BATCH_SIZE,
    });
    for (const session of expired) {
      try {
        await this.expireSession(session);
      } catch {
        this.logger.warn(`Could not expire device-backup upload ${session.id}; it will be retried.`);
      }
    }
    if (expired.length) {
      const expiredArtifacts = await this.prisma.deviceBackupUploadSession.findMany({
        where: {
          id: { in: expired.map(({ id }) => id) },
          status: DeviceBackupUploadStatus.EXPIRED,
          OR: [{ artifactsCleanedAt: null }, { artifacts: { some: {} } }],
        },
        select: {
          id: true,
          objectKey: true,
          parts: { select: { objectKey: true } },
          artifacts: { select: { objectKey: true } },
        },
      });
      for (const session of expiredArtifacts) {
        try {
          await this.removeExpiredArtifacts(session, session);
        } catch {
          this.logger.warn(`Could not clean expired device-backup upload ${session.id}; it will be retried.`);
        }
      }
    }
    const cleanupPending = await this.prisma.deviceBackupUploadSession.findMany({
      where: {
        OR: [
          {
            status: DeviceBackupUploadStatus.EXPIRED,
            OR: [{ artifactsCleanedAt: null }, { artifacts: { some: {} } }],
          },
          {
            status: DeviceBackupUploadStatus.COMPLETED,
            OR: [{ artifactsCleanedAt: null }, { artifacts: { some: {} } }],
          },
        ],
      },
      take: CLEANUP_BATCH_SIZE,
      include: {
        parts: { select: { objectKey: true } },
        artifacts: { select: { objectKey: true } },
      },
    });
    for (const session of cleanupPending) {
      try {
        if (session.status === DeviceBackupUploadStatus.EXPIRED) {
          await this.removeExpiredArtifacts(session, session);
        } else {
          await this.removePartsBestEffort(session, true, session);
        }
      } catch {
        this.logger.warn(`Could not clean device-backup artifacts for session ${session.id}.`);
      }
    }
  }

  private async expireSession(session: {
    id: string;
    userId: string;
    sizeBytes: bigint;
    status: DeviceBackupUploadStatus;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.deviceBackupUploadSession.updateMany({
        where: {
          id: session.id,
          userId: session.userId,
          status: { in: [DeviceBackupUploadStatus.OPEN, DeviceBackupUploadStatus.FINALIZING] },
        },
        data: { status: DeviceBackupUploadStatus.EXPIRED },
      });
      if (changed.count) {
        const released = await tx.subscription.updateMany({
          where: { userId: session.userId, storageReservedBytes: { gte: session.sizeBytes } },
          data: { storageReservedBytes: { decrement: session.sizeBytes } },
        });
        if (!released.count) throw new Error('Device-backup reservation could not be released');
      }
    });
  }

  private async removeExpiredArtifacts(
    session: { id: string; objectKey: string },
    preloaded?: {
      id: string;
      objectKey: string;
      parts: Array<{ objectKey: string }>;
      artifacts: Array<{ objectKey: string }>;
    },
  ): Promise<void> {
    const stillExpired = preloaded ?? await this.prisma.deviceBackupUploadSession.findFirst({
      where: {
        id: session.id,
        status: DeviceBackupUploadStatus.EXPIRED,
        OR: [{ artifactsCleanedAt: null }, { artifacts: { some: {} } }],
      },
      select: { id: true, objectKey: true },
    });
    if (!stillExpired) return;
    await this.removePartsBestEffort(session, false, preloaded);
    await this.objects.delete(stillExpired.objectKey);
    await this.prisma.deviceBackupUploadSession.updateMany({
      where: { id: session.id, status: DeviceBackupUploadStatus.EXPIRED, artifactsCleanedAt: null },
      data: { artifactsCleanedAt: new Date() },
    });
  }

  private async removePartsBestEffort(
    session: { id: string },
    markCleaned = true,
    preloaded?: { parts: Array<{ objectKey: string }>; artifacts: Array<{ objectKey: string }> },
  ): Promise<void> {
    const [parts, artifacts] = preloaded
      ? [preloaded.parts, preloaded.artifacts]
      : await Promise.all([
        this.prisma.deviceBackupUploadPart.findMany({
          where: { sessionId: session.id },
          select: { objectKey: true },
        }),
        this.prisma.deviceBackupUploadArtifact.findMany({
          where: { sessionId: session.id },
          select: { objectKey: true },
        }),
      ]);
    for (const objectKey of new Set([
      ...parts.map((part) => part.objectKey),
      ...artifacts.map((artifact) => artifact.objectKey),
    ])) {
      await this.objects.delete(objectKey);
    }
    await this.prisma.deviceBackupUploadPart.deleteMany({ where: { sessionId: session.id } });
    await this.prisma.deviceBackupUploadArtifact.deleteMany({ where: { sessionId: session.id } });
    if (markCleaned) {
      await this.prisma.deviceBackupUploadSession.updateMany({
        where: { id: session.id, status: DeviceBackupUploadStatus.COMPLETED, artifactsCleanedAt: null },
        data: { artifactsCleanedAt: new Date() },
      });
    }
  }

  private async requeueArtifactCleanup(sessionId: string, objectKey: string): Promise<void> {
    try {
      await this.prisma.deviceBackupUploadArtifact.upsert({
        where: { objectKey },
        create: { sessionId, objectKey },
        update: {},
      });
      await this.prisma.deviceBackupUploadSession.updateMany({
        where: {
          id: sessionId,
          status: { in: [DeviceBackupUploadStatus.EXPIRED, DeviceBackupUploadStatus.COMPLETED] },
        },
        data: { artifactsCleanedAt: null },
      });
    } catch {
      this.logger.warn(`Could not queue orphaned device-backup artifact cleanup for session ${sessionId}.`);
    }
  }

  private async getOwnedSession(userId: string, sessionId: string) {
    const session = await this.prisma.deviceBackupUploadSession.findFirst({ where: { id: sessionId, userId } });
    if (!session) throw new NotFoundException('Upload session not found');
    return session;
  }

  private async reopenFinalizingUpload(session: { id: string; userId: string }): Promise<void> {
    await this.prisma.deviceBackupUploadSession.updateMany({
      where: {
        id: session.id,
        userId: session.userId,
        status: DeviceBackupUploadStatus.FINALIZING,
        expiresAt: { gt: new Date() },
      },
      data: { status: DeviceBackupUploadStatus.OPEN },
    });
  }

  private assertNotExpired(session: { expiresAt: Date; status: DeviceBackupUploadStatus }): void {
    if (
      session.status !== DeviceBackupUploadStatus.COMPLETED
      && (session.expiresAt <= new Date() || session.status === DeviceBackupUploadStatus.EXPIRED)
    ) {
      throw new GoneException('This upload session has expired. Start a new session.');
    }
  }

  private async getCompletedFile(userId: string, fileId: string | null) {
    if (!fileId) throw new NotFoundException('Completed backup file not found');
    const file = await this.prisma.storedFile.findFirst({
      where: {
        id: fileId,
        userId,
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      select: {
        id: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
        folderId: true,
        createdAt: true,
        initialContentDraft: true,
      },
    });
    if (!file) throw new NotFoundException('Completed backup file not found');
    return file;
  }

  private sessionResponse(session: {
    id: string;
    sizeBytes: bigint;
    partSizeBytes: number;
    expiresAt: Date;
    status: DeviceBackupUploadStatus;
  }) {
    return {
      sessionId: session.id,
      status: session.status,
      sizeBytes: session.sizeBytes.toString(),
      chunkSizeBytes: session.partSizeBytes,
      partCount: this.partCount(session.sizeBytes, session.partSizeBytes),
      expiresAt: session.expiresAt,
    };
  }

  private assertIdempotencyMatch(
    session: { originalName: string; mimeType: string; sizeBytes: bigint; sha256: string },
    name: string,
    mimeType: string,
    sizeBytes: bigint,
    sha256: string,
  ): void {
    if (!this.idempotencyMatches(session, name, mimeType, sizeBytes, sha256)) {
      throw new ConflictException('This idempotency key was already used for a different upload.');
    }
  }

  private idempotencyMatches(
    session: { originalName: string; mimeType: string; sizeBytes: bigint; sha256: string },
    name: string,
    mimeType: string,
    sizeBytes: bigint,
    sha256: string,
  ): boolean {
    return session.originalName === name
      && session.mimeType === mimeType
      && session.sizeBytes === sizeBytes
      && session.sha256 === sha256;
  }

  private partCount(sizeBytes: bigint, partSizeBytes: number): number {
    return Math.ceil(Number(sizeBytes) / partSizeBytes);
  }

  private safeName(input: string): string {
    const leaf = input.replace(/\\/g, '/').split('/').pop() ?? '';
    const safe = leaf.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
    if (!safe || safe === '.' || safe === '..') throw new BadRequestException('A valid file name is required.');
    return safe;
  }

  private fileResponse(file: {
    id: string;
    originalName: string;
    mimeType: string;
    sizeBytes: bigint;
    folderId: string | null;
    createdAt: Date;
    initialContentDraft: boolean;
  }) {
    return {
      id: file.id,
      name: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      folderId: file.folderId,
      createdAt: file.createdAt,
      initialContentDraft: file.initialContentDraft,
    };
  }
}
