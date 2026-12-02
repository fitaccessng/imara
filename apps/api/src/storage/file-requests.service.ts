import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Plan, Prisma } from '@prisma/client';
import { createOpaqueToken, hashToken } from '../auth/token';
import { PrismaService } from '../prisma/prisma.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { getPlanMaxUploadBytes } from '../subscriptions/plan-entitlements';
import { EncryptedUploadMetadata, StorageService, UploadInput } from './storage.service';
import { VaultStatus } from '@prisma/client';
import { CreateEncryptedFileRequestDto, EncryptedFileRequestUploadDto } from './file-requests.dto';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

@Injectable()
export class FileRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly plans: PlanCatalogueService,
  ) {}

  async create(userId: string, input: { title: string; message?: string; destinationFolderId?: string }) {
    const vault = await this.prisma.vaultAccount.findUnique({ where: { userId }, select: { status: true } });
    if (vault && vault.status !== VaultStatus.DISABLED) {
      throw new ForbiddenException('Plaintext file requests are disabled while the encrypted vault is active.');
    }
    const token = createOpaqueToken();
    const request = await this.prisma.$transaction(async (tx) => {
      const currentVault = await tx.vaultAccount.findUnique({
        where: { userId },
        select: { status: true },
      });
      if (currentVault && currentVault.status !== VaultStatus.DISABLED) {
        throw new ForbiddenException('Plaintext file requests are disabled while the encrypted vault is active.');
      }
      if (input.destinationFolderId) {
        const folder = await tx.folder.findFirst({
          where: { id: input.destinationFolderId, userId, workspaceId: null },
          select: { id: true },
        });
        if (!folder) throw new NotFoundException('Folder not found');
      }
      return tx.fileRequest.create({
        data: {
          creatorUserId: userId,
          folderId: input.destinationFolderId ?? null,
          tokenHash: hashToken(token),
          title: input.title,
          message: input.message?.trim() || null,
        },
        select: {
          id: true,
          title: true,
          message: true,
          folderId: true,
          folder: { select: { name: true } },
          createdAt: true,
        },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return {
      id: request.id,
      title: request.title,
      message: request.message,
      destinationFolderId: request.folderId,
      destinationFolderName: request.folder?.name ?? null,
      createdAt: request.createdAt,
      token,
      linkPath: `/request/${token}`,
    };
  }

  async createEncrypted(userId: string, input: CreateEncryptedFileRequestDto) {
    const vault = await this.prisma.vaultAccount.findUnique({
      where: { userId },
      select: { status: true, publicKey: true },
    });
    if (vault?.status !== VaultStatus.COMPLETE || !vault.publicKey) {
      throw new ConflictException('Encrypted file requests require a completed vault with a registered public key.');
    }
    const token = createOpaqueToken();
    const request = await this.prisma.$transaction(async (tx) => {
      if (input.destinationFolderId) {
        const folder = await tx.folder.findFirst({
          where: { id: input.destinationFolderId, userId, workspaceId: null },
          select: { id: true },
        });
        if (!folder) throw new NotFoundException('Folder not found');
      }
      return tx.fileRequest.create({
        data: {
          creatorUserId: userId,
          folderId: input.destinationFolderId ?? null,
          tokenHash: hashToken(token),
          title: 'Encrypted file request',
          encryptedTitle: input.encryptedTitle,
          encryptedMessage: input.encryptedMessage ?? null,
          encryptedFolderName: input.encryptedFolderName ?? null,
          encryptedUploadPublicKey: vault.publicKey,
        },
        select: { id: true, createdAt: true },
      });
    });
    return {
      id: request.id,
      encrypted: true,
      createdAt: request.createdAt,
      token,
      linkPath: `/request/${token}`,
    };
  }

  async list(userId: string) {
    const requests = await this.prisma.fileRequest.findMany({
      where: { creatorUserId: userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        title: true,
        message: true,
        folderId: true,
        folder: { select: { name: true } },
        createdAt: true,
        revokedAt: true,
        encryptedTitle: true,
        encryptedMessage: true,
        encryptedFolderName: true,
        creator: { select: { vaultAccount: { select: { status: true } } } },
        _count: {
          select: {
            uploads: {
              where: { status: 'READY', deletedAt: null },
            },
          },
        },
      },
    });
    return requests.map(({ folderId, folder, revokedAt, _count, creator, encryptedTitle, encryptedMessage, encryptedFolderName, ...request }) => {
      const encrypted = creator.vaultAccount?.status === VaultStatus.COMPLETE;
      return {
        ...request,
        title: encrypted ? undefined : request.title,
        message: encrypted ? undefined : request.message,
        encrypted,
        ...(encrypted ? {
          encryptedTitle,
          encryptedMessage,
          encryptedFolderName,
        } : {}),
        destinationFolderId: folderId,
        destinationFolderName: encrypted ? null : folder?.name ?? null,
        uploadCount: _count.uploads,
        revokedAt,
        active: revokedAt === null,
      };
    });
  }

  async revoke(userId: string, id: string): Promise<void> {
    const revoked = await this.prisma.fileRequest.updateMany({
      where: { id, creatorUserId: userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (revoked.count) return;
    const existing = await this.prisma.fileRequest.findFirst({
      where: { id, creatorUserId: userId },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('File request not found');
  }

  private async activeRequest(token: string) {
    if (!TOKEN_PATTERN.test(token)) throw new NotFoundException('File request not found');
    const request = await this.prisma.fileRequest.findFirst({
      where: {
        tokenHash: hashToken(token),
        revokedAt: null,
        creator: { accountStatus: 'ACTIVE' },
      },
      select: {
        id: true,
        title: true,
        encryptedTitle: true,
        encryptedUploadPublicKey: true,
        folderId: true,
        creatorUserId: true,
        createdAt: true,
        creator: { select: { vaultAccount: { select: { status: true, publicKey: true, keyVersion: true } } } },
      },
    });
    if (!request) throw new NotFoundException('File request not found');
    return request;
  }

  async getPublicMetadata(token: string) {
    if (!TOKEN_PATTERN.test(token)) throw new NotFoundException('File request not found');
    const request = await this.prisma.fileRequest.findFirst({
      where: { tokenHash: hashToken(token) },
      select: {
        title: true,
        message: true,
        encryptedTitle: true,
        encryptedMessage: true,
        encryptedFolderName: true,
        encryptedUploadPublicKey: true,
        revokedAt: true,
        folder: { select: { name: true } },
        creator: {
          select: {
            name: true,
            accountStatus: true,
            vaultAccount: { select: { status: true, publicKey: true, keyVersion: true } },
            subscription: {
              select: { id: true, userId: true, plan: true, currentPeriodEnd: true },
            },
          },
        },
      },
    });
    if (!request) throw new NotFoundException('File request not found');
    const plan = request.creator.subscription
      ? await this.plans.currentPlan(request.creator.subscription)
      : Plan.FREE;
    if (request.creator.vaultAccount?.status === VaultStatus.COMPLETE) {
      return {
        encrypted: true,
        encryptedTitle: request.encryptedTitle,
        encryptedMessage: request.encryptedMessage,
        encryptedFolderName: request.encryptedFolderName,
        uploadPublicKey: request.encryptedUploadPublicKey ?? request.creator.vaultAccount.publicKey,
        keyVersion: request.creator.vaultAccount.keyVersion,
        maxUploadBytes: getPlanMaxUploadBytes(plan).toString(),
        active: request.revokedAt === null && request.creator.accountStatus === 'ACTIVE',
        encryptedUploadsEnabled: Boolean(request.encryptedUploadPublicKey && request.encryptedTitle),
      };
    }
    return {
      title: request.title,
      message: request.message,
      ownerName: request.creator.name,
      destinationFolderName: request.folder?.name ?? null,
      maxUploadBytes: getPlanMaxUploadBytes(plan).toString(),
      active: request.revokedAt === null && request.creator.accountStatus === 'ACTIVE',
    };
  }

  async upload(token: string, file: UploadInput, relativePath?: string) {
    const request = await this.activeRequest(token);
    if (request.creator.vaultAccount
      && request.creator.vaultAccount.status !== VaultStatus.DISABLED) {
      throw new ForbiddenException('Plaintext uploads are disabled while the encrypted vault is active.');
    }
    // StorageService owns all per-file, subscription entitlement, and quota checks.
    return this.storage.upload(
      request.creatorUserId,
      file,
      request.folderId ?? undefined,
      undefined,
      request.id,
      relativePath,
    );
  }

  async uploadEncrypted(token: string, file: UploadInput, dto: EncryptedFileRequestUploadDto) {
    const request = await this.activeRequest(token);
    const vault = request.creator.vaultAccount;
    if (vault?.status !== VaultStatus.COMPLETE || !vault.publicKey
      || !request.encryptedTitle || request.encryptedUploadPublicKey !== vault.publicKey) {
      throw new NotFoundException('Encrypted file request not found');
    }
    if (dto.keyVersion !== vault.keyVersion) {
      throw new ConflictException('The encrypted upload key version is not current.');
    }
    const metadata: EncryptedUploadMetadata = {
      encryptedMetadata: dto.encryptedMetadata,
      encryptionNonce: dto.encryptionNonce,
      encryptedFileKeyEnvelope: dto.encryptedFileKeyEnvelope,
      keyVersion: dto.keyVersion,
    };
    return this.storage.upload(
      request.creatorUserId,
      file,
      request.folderId ?? undefined,
      undefined,
      request.id,
      undefined,
      false,
      metadata,
    );
  }
}
