import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  DeviceBackupAssetCategory,
  DeviceBackupAssetStatus,
  DeviceBackupPlatform,
  Prisma,
  StoredFileStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService, hashUploadInput, type UploadInput } from '../storage/storage.service';
import {
  DeviceBackupAssetDto,
  DeviceBackupFailureDto,
  DeviceBackupPlatformInput,
  DeviceBackupProgressDto,
  ReconcileDeviceBackupDto,
} from './device-backups.dto';

const MAX_ASSET_BYTES = 500 * 1024 * 1024;
const STALE_UPLOAD_MS = 60 * 60 * 1000;

type AssetDescriptor = {
  deviceId: string;
  platform: DeviceBackupPlatformInput;
  sourceAssetId: string;
  originalName: string;
  mimeType: string;
  sha256: string;
  sizeBytes: string;
  category: DeviceBackupAssetCategory;
  metadata?: string;
};

@Injectable()
export class DeviceBackupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private descriptor(dto: AssetDescriptor) {
    const size = Number(dto.sizeBytes);
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_ASSET_BYTES) {
      throw new PayloadTooLargeException(`Assets must be between 1 and ${MAX_ASSET_BYTES} bytes.`);
    }
    const sha256 = dto.sha256.toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new BadRequestException('The SHA-256 checksum is invalid.');
    const mimeType = dto.mimeType.trim().toLowerCase();
    if (!/^[!#$&'^_.`|~0-9a-z+-]+\/[!#$&'^_.`|~0-9a-z+-]+$/.test(mimeType)) {
      throw new BadRequestException('The MIME type is invalid.');
    }
    const originalName = dto.originalName.replace(/\\/g, '/').split('/').pop()
      ?.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!originalName || originalName === '.' || originalName === '..') {
      throw new BadRequestException('The original filename is invalid.');
    }
    let metadata: Prisma.InputJsonValue | undefined;
    if (dto.metadata !== undefined && dto.metadata.length) {
      try {
        const parsed: unknown = JSON.parse(dto.metadata);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Metadata must be an object');
        }
        metadata = parsed as Prisma.InputJsonValue;
      } catch {
        throw new BadRequestException('Metadata must be a valid JSON object.');
      }
    }
    return {
      deviceId: dto.deviceId,
      platform: dto.platform as unknown as DeviceBackupPlatform,
      sourceAssetId: dto.sourceAssetId,
      originalName: Array.from(originalName).slice(0, 255).join(''),
      mimeType,
      sha256,
      sizeBytes: BigInt(size),
      category: dto.category,
      metadata,
    };
  }

  private async paused(userId: string): Promise<boolean> {
    const settings = await this.prisma.deviceBackupSettings.findUnique({
      where: { userId },
      select: { paused: true },
    });
    return settings?.paused ?? false;
  }

  async register(userId: string, dto: DeviceBackupAssetDto, file: UploadInput) {
    const descriptor = this.descriptor(dto);
    if (file.size !== Number(descriptor.sizeBytes)) throw new BadRequestException('The declared size does not match the uploaded file.');
    if (await this.paused(userId)) throw new ConflictException('Device backup is paused for this account.');

    const actualHash = await hashUploadInput(file);
    if (actualHash !== descriptor.sha256) throw new BadRequestException('The uploaded file checksum does not match sha256.');

    const existing = await this.prisma.deviceBackupAsset.findUnique({
      where: {
        userId_deviceId_platform_sourceAssetId: {
          userId,
          deviceId: descriptor.deviceId,
          platform: descriptor.platform,
          sourceAssetId: descriptor.sourceAssetId,
        },
      },
      include: { storedFile: true },
    });
    if (existing) {
      this.assertDescriptorMatch(existing, descriptor);
      if (existing.status === DeviceBackupAssetStatus.UPLOADED && existing.storedFile
        && existing.storedFile.status === StoredFileStatus.READY && !existing.storedFile.deletedAt) {
        return { ...this.storedFileResult(existing.storedFile), deduplicated: true };
      }
      if (existing.status === DeviceBackupAssetStatus.UPLOADING
        && existing.updatedAt.getTime() > Date.now() - STALE_UPLOAD_MS) {
        throw new ConflictException('This source asset is already being uploaded.');
      }
      const claimed = await this.prisma.deviceBackupAsset.updateMany({
        where: {
          id: existing.id,
          OR: [
            { status: DeviceBackupAssetStatus.PENDING },
            { status: DeviceBackupAssetStatus.FAILED },
            { status: DeviceBackupAssetStatus.UPLOADING, updatedAt: { lte: new Date(Date.now() - STALE_UPLOAD_MS) } },
            { status: DeviceBackupAssetStatus.UPLOADED },
          ],
        },
        data: { status: DeviceBackupAssetStatus.UPLOADING, progressPercent: 0 },
      });
      if (!claimed.count) throw new ConflictException('This source asset is already being uploaded.');
    } else {
      try {
        await this.prisma.deviceBackupAsset.create({
          data: {
            userId,
            ...descriptor,
            status: DeviceBackupAssetStatus.UPLOADING,
            progressPercent: 0,
          },
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new ConflictException('This source asset is already being uploaded.');
        }
        throw error;
      }
    }

    try {
      const duplicate = await this.prisma.storedFile.findFirst({
        where: {
          userId,
          workspaceId: null,
          eventId: null,
          status: StoredFileStatus.READY,
          deletedAt: null,
          contentHash: descriptor.sha256,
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
      if (duplicate) {
        await this.prisma.deviceBackupAsset.update({
          where: {
            userId_deviceId_platform_sourceAssetId: {
              userId,
              deviceId: descriptor.deviceId,
              platform: descriptor.platform,
              sourceAssetId: descriptor.sourceAssetId,
            },
          },
          data: { storedFileId: duplicate.id, status: DeviceBackupAssetStatus.UPLOADED, progressPercent: 100 },
        });
        return { ...this.storedFileResult(duplicate), deduplicated: true };
      }

      const ordinaryFile = await this.storage.upload(userId, {
        ...file,
        originalname: descriptor.originalName,
        mimetype: descriptor.mimeType,
      });
      await this.prisma.deviceBackupAsset.update({
        where: {
          userId_deviceId_platform_sourceAssetId: {
            userId,
            deviceId: descriptor.deviceId,
            platform: descriptor.platform,
            sourceAssetId: descriptor.sourceAssetId,
          },
        },
        data: {
          storedFileId: ordinaryFile.id,
          status: DeviceBackupAssetStatus.UPLOADED,
          progressPercent: 100,
        },
      });
      return { ...ordinaryFile, deduplicated: false };
    } catch (error) {
      await this.prisma.deviceBackupAsset.updateMany({
        where: {
          userId,
          deviceId: descriptor.deviceId,
          platform: descriptor.platform,
          sourceAssetId: descriptor.sourceAssetId,
          status: DeviceBackupAssetStatus.UPLOADING,
        },
        data: { status: DeviceBackupAssetStatus.FAILED, progressPercent: 0 },
      });
      throw error;
    }
  }

  async reportProgress(userId: string, dto: DeviceBackupProgressDto) {
    const descriptor = this.descriptor(dto);
    const key = {
      userId,
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      sourceAssetId: descriptor.sourceAssetId,
    };
    const existing = await this.prisma.deviceBackupAsset.findUnique({
      where: { userId_deviceId_platform_sourceAssetId: key },
      select: {
        id: true,
        status: true,
        sha256: true,
        sizeBytes: true,
        platform: true,
        originalName: true,
        mimeType: true,
        category: true,
      },
    });
    if (existing) {
      this.assertDescriptorMatch(existing, descriptor);
      await this.prisma.deviceBackupAsset.updateMany({
        where: {
          id: existing.id,
          status: { in: [DeviceBackupAssetStatus.PENDING, DeviceBackupAssetStatus.UPLOADING] },
        },
        data: {
          progressPercent: dto.progressPercent,
        },
      });
    } else {
      await this.prisma.deviceBackupAsset.create({
        data: {
          ...key,
          ...descriptor,
          status: DeviceBackupAssetStatus.PENDING,
          progressPercent: dto.progressPercent,
        },
      });
    }
    return { sourceAssetId: dto.sourceAssetId, progressPercent: dto.progressPercent };
  }

  async reportFailure(userId: string, dto: DeviceBackupFailureDto) {
    const key = {
      userId,
      deviceId: dto.deviceId,
      platform: dto.platform as unknown as DeviceBackupPlatform,
      sourceAssetId: dto.sourceAssetId,
    };
    await this.prisma.deviceBackupAsset.updateMany({
      where: {
        ...key,
        status: {
          in: [
            DeviceBackupAssetStatus.PENDING,
            DeviceBackupAssetStatus.UPLOADING,
            DeviceBackupAssetStatus.FAILED,
          ],
        },
      },
      data: { status: DeviceBackupAssetStatus.FAILED, progressPercent: 0 },
    });
    const current = await this.prisma.deviceBackupAsset.findUnique({
      where: {
        userId_deviceId_platform_sourceAssetId: key,
      },
      select: { sourceAssetId: true, status: true },
    });
    if (!current) throw new NotFoundException('Device backup asset not found.');
    return { sourceAssetId: current.sourceAssetId, status: current.status };
  }

  async reconcile(userId: string, dto: ReconcileDeviceBackupDto) {
    if (await this.paused(userId)) throw new ConflictException('Device backup is paused for this account.');
    const descriptors = dto.assets.map((item) => this.descriptor({ ...dto, ...item }));
    const ids = descriptors.map(({ sourceAssetId }) => sourceAssetId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('sourceAssetId values must be unique in a reconciliation batch.');
    if (!descriptors.length) return { deviceId: dto.deviceId, assets: [] };

    const identity = {
      userId,
      deviceId: dto.deviceId,
      platform: dto.platform as unknown as DeviceBackupPlatform,
      sourceAssetId: { in: ids },
    };
    const existing = await this.prisma.deviceBackupAsset.findMany({
      where: identity,
      select: {
        id: true,
        sourceAssetId: true,
        sha256: true,
        sizeBytes: true,
        platform: true,
        originalName: true,
        mimeType: true,
        category: true,
        status: true,
        progressPercent: true,
        storedFileId: true,
        storedFile: {
          select: {
            userId: true,
            workspaceId: true,
            eventId: true,
            status: true,
            deletedAt: true,
          },
        },
      },
    });
    const existingById = new Map(existing.map((record) => [record.sourceAssetId, record]));
    for (const asset of descriptors) {
      const current = existingById.get(asset.sourceAssetId);
      if (current) this.assertDescriptorMatch(current, asset);
    }

    const missing = descriptors.filter((asset) => !existingById.has(asset.sourceAssetId));
    if (missing.length) {
      await this.prisma.deviceBackupAsset.createMany({
        data: missing.map((asset) => ({
          userId,
          ...asset,
          status: DeviceBackupAssetStatus.PENDING,
          progressPercent: 0,
        })),
        skipDuplicates: true,
      });
    }

    const records = await this.prisma.deviceBackupAsset.findMany({
      where: {
        ...identity,
      },
      select: {
        id: true,
        sourceAssetId: true,
        sha256: true,
        sizeBytes: true,
        platform: true,
        originalName: true,
        mimeType: true,
        category: true,
        status: true,
        progressPercent: true,
        storedFileId: true,
        storedFile: {
          select: {
            userId: true,
            workspaceId: true,
            eventId: true,
            status: true,
            deletedAt: true,
          },
        },
      },
    });
    const byId = new Map(records.map((record) => [record.sourceAssetId, record]));
    const hashes = [...new Set(descriptors.map(({ sha256 }) => sha256))];
    const files = await this.prisma.storedFile.findMany({
      where: {
        userId,
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
        contentHash: { in: hashes },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, contentHash: true, sizeBytes: true },
    });
    const fileByDigestAndSize = new Map(
      files.map((file) => [`${file.contentHash}:${file.sizeBytes}`, file]),
    );
    const updates: Array<{
      id: string;
      expectedStatus: DeviceBackupAssetStatus;
      expectedStoredFileId: string | null;
      status: DeviceBackupAssetStatus;
      progressPercent: number;
      storedFileId: string | null;
    }> = [];
    for (const asset of descriptors) {
      const current = byId.get(asset.sourceAssetId);
      if (!current) continue;

      const attachedFileIsValid = Boolean(
        current.storedFile
        && current.storedFile.userId === userId
        && current.storedFile.workspaceId === null
        && current.storedFile.eventId === null
        && current.storedFile.status === StoredFileStatus.READY
        && !current.storedFile.deletedAt,
      );
      const attachedFileWasDeleted = !current.storedFile || current.storedFile.deletedAt !== null;
      if (current.status === DeviceBackupAssetStatus.UPLOADED && attachedFileIsValid) continue;

      const matchingFile = fileByDigestAndSize.get(`${asset.sha256}:${asset.sizeBytes}`);
      if (matchingFile) {
        updates.push({
          id: current.id,
          expectedStatus: current.status,
          expectedStoredFileId: current.storedFileId,
          status: DeviceBackupAssetStatus.UPLOADED,
          progressPercent: 100,
          storedFileId: matchingFile.id,
        });
      } else if (current.status === DeviceBackupAssetStatus.UPLOADED && attachedFileWasDeleted) {
        updates.push({
          id: current.id,
          expectedStatus: DeviceBackupAssetStatus.UPLOADED,
          expectedStoredFileId: current.storedFileId,
          status: DeviceBackupAssetStatus.PENDING,
          progressPercent: 0,
          storedFileId: null,
        });
      }
    }
    if (updates.length) {
      const updateValues = updates.map((update) => Prisma.sql`(
        ${update.id}::uuid,
        ${userId}::uuid,
        ${update.expectedStatus}::"DeviceBackupAssetStatus",
        ${update.expectedStoredFileId}::uuid,
        ${update.status}::"DeviceBackupAssetStatus",
        ${update.progressPercent}::integer,
        ${update.storedFileId}::uuid
      )`);
      await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "DeviceBackupAsset" AS asset
        SET
          "status" = changes."nextStatus",
          "progressPercent" = changes."nextProgressPercent",
          "storedFileId" = changes."nextStoredFileId",
          "updatedAt" = CURRENT_TIMESTAMP
        FROM (VALUES ${Prisma.join(updateValues)}) AS changes(
          "id",
          "userId",
          "expectedStatus",
          "expectedStoredFileId",
          "nextStatus",
          "nextProgressPercent",
          "nextStoredFileId"
        )
        WHERE asset."id" = changes."id"
          AND asset."userId" = changes."userId"
          AND asset."status" = changes."expectedStatus"
          AND asset."storedFileId" IS NOT DISTINCT FROM changes."expectedStoredFileId"
      `);
      const refreshed = await this.prisma.deviceBackupAsset.findMany({
        where: identity,
        select: {
          id: true,
          sourceAssetId: true,
          sha256: true,
          sizeBytes: true,
          platform: true,
          originalName: true,
          mimeType: true,
          category: true,
          status: true,
          progressPercent: true,
          storedFileId: true,
          storedFile: {
            select: {
              userId: true,
              workspaceId: true,
              eventId: true,
              status: true,
              deletedAt: true,
            },
          },
        },
      });
      for (const record of refreshed) byId.set(record.sourceAssetId, record);
    }

    return {
      deviceId: dto.deviceId,
      assets: descriptors.map((asset) => {
        const record = byId.get(asset.sourceAssetId);
        const uploaded = record?.status === DeviceBackupAssetStatus.UPLOADED
          && record.storedFile?.userId === userId
          && record.storedFile.workspaceId === null
          && record.storedFile.eventId === null
          && record.storedFile.status === StoredFileStatus.READY
          && !record.storedFile.deletedAt;
        return {
          sourceAssetId: asset.sourceAssetId,
          status: record?.status ?? DeviceBackupAssetStatus.PENDING,
          uploaded,
          progressPercent: uploaded ? 100 : record?.progressPercent ?? 0,
          storedFileId: uploaded ? record?.storedFileId : null,
        };
      }),
    };
  }

  async dashboard(userId: string) {
    const categories = Object.values(DeviceBackupAssetCategory);
    const [settings, total, uploaded, inProgress, failed, last, categoryRows, uploadedCategoryRows] = await Promise.all([
      this.prisma.deviceBackupSettings.findUnique({ where: { userId }, select: { paused: true, updatedAt: true } }),
      this.prisma.deviceBackupAsset.count({ where: { userId } }),
      this.prisma.deviceBackupAsset.aggregate({
        where: {
          userId,
          status: DeviceBackupAssetStatus.UPLOADED,
          storedFile: { userId, status: StoredFileStatus.READY, deletedAt: null },
        },
        _count: { _all: true },
        _sum: { sizeBytes: true },
      }),
      this.prisma.deviceBackupAsset.count({
        where: { userId, status: { in: [DeviceBackupAssetStatus.PENDING, DeviceBackupAssetStatus.UPLOADING] } },
      }),
      this.prisma.deviceBackupAsset.count({
        where: { userId, status: DeviceBackupAssetStatus.FAILED },
      }),
      this.prisma.deviceBackupAsset.findFirst({
        where: { userId, status: DeviceBackupAssetStatus.UPLOADED },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true },
      }),
      this.prisma.deviceBackupAsset.groupBy({
        by: ['category', 'status'],
        where: { userId },
        _count: { _all: true },
      }),
      this.prisma.deviceBackupAsset.groupBy({
        by: ['category'],
        where: {
          userId,
          status: DeviceBackupAssetStatus.UPLOADED,
          storedFile: { userId, status: StoredFileStatus.READY, deletedAt: null },
        },
        _count: { _all: true },
      }),
    ]);
    const categoryCounts = Object.fromEntries(categories.map((category) => {
      const rows = categoryRows.filter((row) => row.category === category);
      return [category, {
        totalAssets: rows.reduce((sum, row) => sum + row._count._all, 0),
        uploadedAssets: uploadedCategoryRows.find((row) => row.category === category)?._count._all ?? 0,
        inProgressAssets: rows
          .filter((row) => row.status === DeviceBackupAssetStatus.PENDING || row.status === DeviceBackupAssetStatus.UPLOADING)
          .reduce((sum, row) => sum + row._count._all, 0),
        failedAssets: rows
          .filter((row) => row.status === DeviceBackupAssetStatus.FAILED)
          .reduce((sum, row) => sum + row._count._all, 0),
      }];
    }));
    return {
      paused: settings?.paused ?? false,
      totalAssets: total,
      uploadedAssets: uploaded._count._all,
      uploadedBytes: (uploaded._sum.sizeBytes ?? 0n).toString(),
      inProgressAssets: inProgress,
      failedAssets: failed,
      categoryCounts,
      lastBackupAt: last?.updatedAt ?? null,
    };
  }

  async getSettings(userId: string) {
    const settings = await this.prisma.deviceBackupSettings.findUnique({ where: { userId } });
    return { paused: settings?.paused ?? false, updatedAt: settings?.updatedAt ?? null };
  }

  async updateSettings(userId: string, paused: boolean) {
    const settings = await this.prisma.deviceBackupSettings.upsert({
      where: { userId },
      create: { userId, paused },
      update: { paused },
      select: { paused: true, updatedAt: true },
    });
    return settings;
  }

  async history(userId: string, cursor?: string, limitInput?: string) {
    const limit = limitInput === undefined ? 25 : Number(limitInput);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new BadRequestException('limit must be from 1 to 100.');
    if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[4][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cursor)) {
      throw new BadRequestException('cursor must be a UUID.');
    }
    const rows = await this.prisma.deviceBackupAsset.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit,
      select: {
        id: true,
        deviceId: true,
        platform: true,
        sourceAssetId: true,
        originalName: true,
        mimeType: true,
        category: true,
        sizeBytes: true,
        sha256: true,
        metadata: true,
        status: true,
        progressPercent: true,
        createdAt: true,
        updatedAt: true,
        storedFileId: true,
      },
    });
    return {
      items: rows.map(({ sizeBytes, metadata, ...item }) => ({
        ...item,
        sizeBytes: sizeBytes.toString(),
        metadata: this.redactMetadata(metadata),
      })),
      nextCursor: rows.length === limit ? rows[rows.length - 1].id : null,
    };
  }

  private assertDescriptorMatch(
    existing: {
      sha256: string;
      sizeBytes: bigint;
      platform?: DeviceBackupPlatform;
      originalName?: string;
      mimeType?: string;
      category?: DeviceBackupAssetCategory;
    },
    descriptor: {
      sha256: string;
      sizeBytes: bigint;
      platform: DeviceBackupPlatform;
      originalName: string;
      mimeType: string;
      category: DeviceBackupAssetCategory;
    },
  ) {
    if (existing.sha256 !== descriptor.sha256 || existing.sizeBytes !== descriptor.sizeBytes
      || (existing.platform !== undefined && existing.platform !== descriptor.platform)
      || (existing.originalName !== undefined && existing.originalName !== descriptor.originalName)
      || (existing.mimeType !== undefined && existing.mimeType !== descriptor.mimeType)
      || (existing.category !== undefined && existing.category !== descriptor.category)) {
      throw new ConflictException('The source asset id is already registered with different content.');
    }
  }

  private storedFileResult(file: {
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
      originalName: file.originalName,
      name: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      folderId: file.folderId,
      createdAt: file.createdAt,
      initialContentDraft: file.initialContentDraft,
    };
  }

  private redactMetadata(metadata: Prisma.JsonValue | null): Prisma.JsonValue | null {
    if (metadata === null || typeof metadata !== 'object') return metadata;
    if (Array.isArray(metadata)) return metadata.map((value) => this.redactMetadata(value) ?? null);
    const safe: Record<string, Prisma.JsonValue> = {};
    for (const [key, value] of Object.entries(metadata)) {
      if (/(?:token|secret|password|credential|private.?key|access.?key|api.?key|authorization|session.?key)/i.test(key)) continue;
      if (value === undefined) continue;
      const redacted = this.redactMetadata(value);
      if (redacted !== null) safe[key] = redacted;
    }
    return safe;
  }
}
