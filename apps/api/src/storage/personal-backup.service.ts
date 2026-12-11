import { randomUUID, createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  PersonalBackupItemStatus,
  PersonalBackupStatus,
  Prisma,
  StoredFileStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { getPlanLimitMessage } from '../subscriptions/plan-entitlements';
import { ObjectStorageService } from './object-storage.service';
import { StorageService } from './storage.service';
import type {
  CreatePersonalBackupDto,
  PersonalBackupSelectionQueryDto,
  RestorePersonalBackupDto,
  UpdatePersonalBackupSettingsDto,
} from './personal-backup.dto';

const WORKER_INTERVAL_MS = 5_000;
const WORKER_BATCH_SIZE = 5;
const LEASE_MS = 2 * 60 * 60 * 1000;
const MAX_BACKUP_FILES = 100;
const MAX_BACKUP_BYTES = 2n * 1024n * 1024n * 1024n;
const MAX_RESTORE_FILES = 25;
const MAX_RESTORE_BYTES = 500n * 1024n * 1024n;
const RETENTION_BATCH_SIZE = 20;

type EligibleFile = {
  id: string;
  objectKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: bigint;
  contentHash: string | null;
  updatedAt: Date;
};

@Injectable()
export class PersonalBackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PersonalBackupService.name);
  private timer?: NodeJS.Timeout;
  private processing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly objects: ObjectStorageService,
    private readonly plans: PlanCatalogueService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(process.env.PERSONAL_BACKUP_WORKER_INTERVAL_MS ?? WORKER_INTERVAL_MS);
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
      throw new Error('PERSONAL_BACKUP_WORKER_INTERVAL_MS must be an integer of at least 1000');
    }
    this.timer = setInterval(() => {
      void this.processPending().catch(() => this.logger.error('Personal backup worker cycle failed.'));
    }, intervalMs);
    this.timer.unref();
    void this.processPending().catch(() => this.logger.error('Personal backup worker startup cycle failed.'));
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async getSettings(userId: string) {
    const settings = await this.ensureSettings(userId);
    return this.settingsResponse(settings);
  }

  async updateSettings(userId: string, dto: UpdatePersonalBackupSettingsDto) {
    if (!Object.keys(dto).length) throw new BadRequestException('At least one setting must be provided.');
    if (dto.includeFolderIds?.length) {
      const owned = await this.prisma.folder.findMany({
        where: { userId, workspaceId: null, id: { in: dto.includeFolderIds } },
        select: { id: true },
      });
      if (owned.length !== new Set(dto.includeFolderIds).size) {
        throw new BadRequestException('One or more selected folders are not available.');
      }
    }
    if (dto.includeFileIds?.length) {
      dto.includeFileIds = [...new Set(dto.includeFileIds)];
      const eligible = await this.prisma.storedFile.findMany({
        where: {
          userId,
          workspaceId: null,
          eventId: null,
          deletedAt: null,
          status: StoredFileStatus.READY,
          encrypted: false,
          id: { in: dto.includeFileIds },
        },
        select: { id: true },
      });
      if (eligible.length !== dto.includeFileIds.length) {
        throw new BadRequestException('One or more selected files are not available for personal backup.');
      }
    } else if (dto.includeFileIds) {
      dto.includeFileIds = [];
    }
    if (dto.includeFileTypes) {
      dto.includeFileTypes = [...new Set(dto.includeFileTypes.map((type) => type.trim().toLowerCase()))];
      if (dto.includeFileTypes.some((type) => !type || !/^(?:[a-z0-9.+-]+\/(?:[a-z0-9.+*-]+)|\.[a-z0-9]{1,16})$/.test(type))) {
        throw new BadRequestException('File types must be MIME types, MIME wildcards, or extensions.');
      }
    }
    if (dto.includeFolderIds) dto.includeFolderIds = [...new Set(dto.includeFolderIds)];

    const current = await this.ensureSettings(userId);
    const mode = dto.mode ?? current.mode;
    const frequency = dto.frequency ?? current.frequency;
    const nextBackupAt = mode === 'automatic'
      ? (dto.mode !== undefined || dto.frequency !== undefined || !current.nextBackupAt
        ? this.advanceDate(new Date(), frequency)
        : current.nextBackupAt)
      : null;
    const updated = await this.prisma.personalBackupSettings.update({
      where: { userId },
      data: { ...dto, mode, frequency, nextBackupAt },
    });
    return this.settingsResponse(updated);
  }

  async dashboard(userId: string) {
    const [settings, latest, latestCompleted, total, backups] = await Promise.all([
      this.ensureSettings(userId),
      this.prisma.personalBackupSession.findFirst({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { status: true },
      }),
      this.prisma.personalBackupSession.findFirst({
        where: { userId, status: PersonalBackupStatus.COMPLETED },
        orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
        select: { fileCount: true, completedAt: true },
      }),
      this.prisma.personalBackupSession.aggregate({
        where: { userId },
        _sum: { sizeBytes: true },
      }),
      this.prisma.personalBackupSession.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 5,
      }),
    ]);
    const status = !latest
      ? 'never'
      : latest.status === PersonalBackupStatus.QUEUED || latest.status === PersonalBackupStatus.RUNNING
        ? 'running'
        : latest.status === PersonalBackupStatus.FAILED
          ? 'failed'
          : 'ready';
    return {
      summary: {
        protectedFiles: latestCompleted?.fileCount ?? 0,
        storageUsedBytes: (total._sum.sizeBytes ?? 0n).toString(),
        lastBackupAt: latestCompleted?.completedAt?.toISOString() ?? null,
        nextBackupAt: settings.mode === 'automatic' ? settings.nextBackupAt?.toISOString() ?? null : null,
        status,
      },
      settings: this.settingsResponse(settings),
      recentBackups: backups.map((backup) => this.sessionResponse(backup)),
    };
  }

  async list(userId: string) {
    const backups = await this.prisma.personalBackupSession.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    return { items: backups.map((backup) => this.sessionResponse(backup)), limit: 50 };
  }

  async selection(userId: string, query: PersonalBackupSelectionQueryDto) {
    const limit = query.limit ?? 50;
    const [fileRows, folderRows] = await Promise.all([
      this.prisma.storedFile.findMany({
        where: {
          userId,
          workspaceId: null,
          eventId: null,
          deletedAt: null,
          status: StoredFileStatus.READY,
          encrypted: false,
          ...(query.fileCursor ? { id: { gt: query.fileCursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit + 1,
        select: {
          id: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          folderId: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.folder.findMany({
        where: {
          userId,
          workspaceId: null,
          ...(query.folderCursor ? { id: { gt: query.folderCursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: limit + 1,
        select: { id: true, name: true, parentFolderId: true, createdAt: true, updatedAt: true },
      }),
    ]);
    const files = fileRows.slice(0, limit);
    const folders = folderRows.slice(0, limit);
    return {
      files: files.map(({ originalName, sizeBytes, ...file }) => ({
        ...file,
        name: originalName,
        originalName,
        sizeBytes: sizeBytes.toString(),
      })),
      folders,
      pagination: {
        limit,
        hasMoreFiles: fileRows.length > limit,
        nextFileCursor: files.at(-1)?.id ?? query.fileCursor ?? null,
        hasMoreFolders: folderRows.length > limit,
        nextFolderCursor: folders.at(-1)?.id ?? query.folderCursor ?? null,
      },
    };
  }

  async create(userId: string, dto: CreatePersonalBackupDto, idempotencyKey?: string) {
    if (dto.fileIds && new Set(dto.fileIds).size !== dto.fileIds.length) {
      throw new BadRequestException('fileIds must not contain duplicates.');
    }
    const requestHash = createHash('sha256')
      .update(JSON.stringify(dto.fileIds ? [...dto.fileIds].sort() : null))
      .digest('hex');
    if (idempotencyKey) {
      const prior = await this.prisma.personalBackupSession.findFirst({
        where: { userId, idempotencyKey },
      });
      if (prior) return this.idempotentResponse(prior, requestHash);
    }
    const settings = await this.ensureSettings(userId);
    return this.queueBackup(userId, dto.fileIds, settings, null, idempotencyKey, requestHash);
  }

  async detail(userId: string, backupId: string) {
    const backup = await this.prisma.personalBackupSession.findFirst({
      where: { id: backupId, userId },
      include: { files: { where: { status: PersonalBackupItemStatus.COMPLETED }, orderBy: { createdAt: 'asc' } } },
    });
    if (!backup) throw new NotFoundException('Backup not found.');
    return {
      ...this.sessionResponse(backup),
      files: backup.files.map((file) => ({
        id: file.id,
        sourceFileId: file.sourceFileId,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes.toString(),
        contentHash: file.contentHash,
        createdAt: file.createdAt.toISOString(),
      })),
    };
  }

  async restore(userId: string, backupId: string, dto: RestorePersonalBackupDto) {
    if (dto.fileIds.length === 0) {
      return {
        status: 'completed' as const,
        files: [],
        restoredFiles: [],
        failedFileIds: [],
        failures: [],
        cleanupWarnings: [],
      };
    }
    if (new Set(dto.fileIds).size !== dto.fileIds.length) {
      throw new BadRequestException('fileIds must not contain duplicates.');
    }
    if (dto.fileIds.length > MAX_RESTORE_FILES) {
      throw new PayloadTooLargeException(`Restore at most ${MAX_RESTORE_FILES} files at a time.`);
    }
    const backup = await this.prisma.personalBackupSession.findFirst({
      where: { id: backupId, userId },
      select: { id: true },
    });
    if (!backup) throw new NotFoundException('Backup not found.');
    if (dto.destinationFolderId) {
      const folder = await this.prisma.folder.findFirst({
        where: { id: dto.destinationFolderId, userId, workspaceId: null },
        select: { id: true },
      });
      if (!folder) throw new NotFoundException('Destination folder not found.');
    }
    const items = await this.prisma.personalBackupItem.findMany({
      where: {
        backupId,
        id: { in: dto.fileIds },
        status: PersonalBackupItemStatus.COMPLETED,
        objectKey: { not: null },
      },
    });
    if (items.length !== dto.fileIds.length) throw new NotFoundException('One or more backed-up files were not found.');
    const totalBytes = items.reduce((total, item) => total + item.sizeBytes, 0n);
    if (totalBytes > MAX_RESTORE_BYTES) {
      throw new PayloadTooLargeException('Restore a smaller batch of files (maximum 500 MiB).');
    }

    const restored = [];
    const restoredFiles: Array<{ backupItemId: string; file: unknown }> = [];
    const failedFileIds: string[] = [];
    const failures: Array<{ backupItemId: string; code: 'INTEGRITY_CHECK_FAILED' | 'RESTORE_FAILED' }> = [];
    const cleanupWarnings: Array<{ backupItemId: string; code: 'TEMP_CLEANUP_FAILED' }> = [];
    let occupiedRestoreNames: Set<string> | undefined;
    for (const item of items) {
      let tempDir: string | undefined;
      let failureCode: 'INTEGRITY_CHECK_FAILED' | 'RESTORE_FAILED' = 'RESTORE_FAILED';
      try {
        tempDir = await mkdtemp(path.join(os.tmpdir(), 'personal-backup-restore-'));
        const tempPath = path.join(tempDir, 'restore');
        const object = await this.objects.get(item.objectKey!);
        const hash = createHash('sha256');
        let actualSize = 0n;
        const meter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            actualSize += BigInt(chunk.length);
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        await pipeline(object.body, meter, createWriteStream(tempPath, { flags: 'wx' }));
        const actualHash = hash.digest('hex');
        if (actualSize !== item.sizeBytes || actualHash !== item.contentHash) {
          failureCode = 'INTEGRITY_CHECK_FAILED';
          throw new ConflictException('A backed-up file failed its integrity check.');
        }
        occupiedRestoreNames ??= await this.getOccupiedRestoreNames(userId, dto.destinationFolderId ?? null);
        const reservation = await this.reserveRestoredName(
          userId,
          dto.destinationFolderId ?? null,
          item.name,
          occupiedRestoreNames,
        );
        try {
          const restoredFile = await this.storage.upload(userId, {
            path: tempPath,
            size: Number(item.sizeBytes),
            originalname: reservation.name,
            mimetype: item.mimeType,
          }, dto.destinationFolderId ?? undefined);
          restored.push(restoredFile);
          restoredFiles.push({ backupItemId: item.id, file: restoredFile });
        } finally {
          try {
            await this.prisma.personalBackupRestoreReservation.deleteMany({
              where: { id: reservation.id, userId },
            });
          } catch {
            this.logger.error(`Could not release restored-name reservation ${reservation.id}.`);
          }
        }
      } catch (error) {
        failedFileIds.push(item.id);
        failures.push({ backupItemId: item.id, code: failureCode });
        this.logger.warn(`Personal backup restore item ${item.id} failed (${error instanceof Error ? error.name : 'unknown error'}).`);
      } finally {
        if (tempDir) {
          try {
            await rm(tempDir, { recursive: true, force: true });
          } catch {
            cleanupWarnings.push({ backupItemId: item.id, code: 'TEMP_CLEANUP_FAILED' });
            this.logger.error(`Could not remove temporary personal backup restore data for item ${item.id}.`);
          }
        }
      }
    }
    const outcome = {
      status: failures.length > 0
        ? restored.length > 0 ? 'partial' : 'failed'
        : cleanupWarnings.length > 0 ? 'completed_with_warnings' : 'completed',
      files: restored,
      restoredFiles,
      failedFileIds,
      failures,
      cleanupWarnings,
    };
    await this.notifyRestoreOutcome(userId, backupId, dto, outcome);
    return outcome;
  }

  private async notifyRestoreOutcome(
    userId: string,
    backupId: string,
    dto: RestorePersonalBackupDto,
    outcome: {
      status: string;
      files: unknown[];
      failedFileIds: string[];
      cleanupWarnings: Array<{ backupItemId: string; code: string }>;
    },
  ): Promise<void> {
    try {
      const preferences = await this.prisma.personalBackupSettings.findUnique({
        where: { userId },
        select: { notificationsEnabled: true },
      });
      if (!preferences?.notificationsEnabled) return;

      const restoredCount = outcome.files.length;
      const failedCount = outcome.failedFileIds.length;
      const requestedCount = dto.fileIds.length;
      let type = 'PERSONAL_BACKUP_RESTORE_COMPLETED';
      let message = `Successfully restored ${restoredCount} file${restoredCount === 1 ? '' : 's'} from your backup.`;
      if (outcome.status === 'partial') {
        type = 'PERSONAL_BACKUP_RESTORE_PARTIAL';
        message = `Restored ${restoredCount} of ${requestedCount} selected files; ${failedCount} could not be restored.`;
      } else if (outcome.status === 'failed') {
        type = 'PERSONAL_BACKUP_RESTORE_FAILED';
        message = `Restore failed: none of the ${requestedCount} selected files could be restored.`;
      } else if (outcome.status === 'completed_with_warnings') {
        type = 'PERSONAL_BACKUP_RESTORE_COMPLETED';
        message = `Restored ${restoredCount} file${restoredCount === 1 ? '' : 's'}, but temporary restore data could not be removed for ${outcome.cleanupWarnings.length} item${outcome.cleanupWarnings.length === 1 ? '' : 's'}.`;
      }

      const requestHash = createHash('sha256')
        .update(JSON.stringify({
          userId,
          backupId,
          fileIds: [...dto.fileIds].sort(),
          destinationFolderId: dto.destinationFolderId ?? null,
          status: outcome.status,
        }))
        .digest('hex');
      const sourceKey = `personal-backup-restore:${backupId}:${outcome.status}:${requestHash}`;
      await this.prisma.notification.upsert({
        where: { sourceKey },
        create: {
          userId,
          type,
          message,
          metadata: {
            backupId,
            status: outcome.status,
            requestedCount,
            restoredCount,
            failedCount,
            cleanupWarningCount: outcome.cleanupWarnings.length,
          },
          sourceKey,
        },
        update: {},
      });
    } catch (error) {
      // The restore result must still be returned if notification persistence is down.
      this.logger.warn(`Could not create personal backup restore notification (${error instanceof Error ? error.name : 'unknown error'}).`);
    }
  }

  async download(userId: string, backupId: string, itemId: string) {
    const item = await this.prisma.personalBackupItem.findFirst({
      where: {
        id: itemId,
        backupId,
        status: PersonalBackupItemStatus.COMPLETED,
        objectKey: { not: null },
        backup: { userId },
      },
      select: { objectKey: true, name: true, mimeType: true, sizeBytes: true },
    });
    if (!item) throw new NotFoundException('Backed-up file not found.');
    const stored = await this.objects.get(item.objectKey!);
    return { ...stored, name: item.name, mimeType: item.mimeType, sizeBytes: item.sizeBytes.toString() };
  }

  async preview(userId: string, backupId: string, itemId: string) {
    const file = await this.download(userId, backupId, itemId);
    return {
      ...file,
      inline: this.isSafePreviewType(file.mimeType),
    };
  }

  async processPending(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      await this.enqueueScheduledBackups();
      const queued = await this.prisma.personalBackupSession.findMany({
        where: {
          OR: [
            { status: PersonalBackupStatus.QUEUED },
            { status: PersonalBackupStatus.RUNNING, leaseUntil: { lte: new Date() } },
          ],
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: WORKER_BATCH_SIZE,
        select: { id: true },
      });
      for (const candidate of queued) await this.claimAndProcess(candidate.id);
      await this.cleanupExpiredBackups();
    } finally {
      this.processing = false;
    }
  }

  private async queueBackup(
    userId: string,
    requestedFileIds: string[] | undefined,
    settings: {
      mode: string;
      frequency: string;
      includeFileTypes: string[];
      includeFolderIds: string[];
      includeFileIds: string[];
      nextBackupAt?: Date | null;
    },
    scheduledFor: Date | null,
    idempotencyKey: string | null = null,
    requestHash: string | null = null,
  ) {
    const files = await this.selectEligibleFiles(userId, requestedFileIds, settings);
    if (files.length > MAX_BACKUP_FILES) {
      throw new PayloadTooLargeException(`A backup can contain at most ${MAX_BACKUP_FILES} files.`);
    }
    const totalBytes = files.reduce((total, file) => total + file.sizeBytes, 0n);
    if (totalBytes > MAX_BACKUP_BYTES) {
      throw new PayloadTooLargeException('A backup cannot exceed 2 GiB.');
    }
    const id = randomUUID();
    const now = new Date();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const backup = await this.prisma.$transaction(async (tx) => {
          if (scheduledFor) {
            const claimed = await tx.personalBackupSettings.updateMany({
              where: { userId, mode: 'automatic', nextBackupAt: { lte: now } },
              data: { nextBackupAt: this.nextScheduledDate(settings.frequency, scheduledFor, now) },
            });
            if (!claimed.count) return null;
          }
          if (totalBytes > 0n) {
            const subscription = await tx.subscription.findUnique({ where: { userId } });
            if (!subscription) throw new NotFoundException('Subscription not found.');
            const plan = await this.plans.currentPlan(subscription, tx);
            const entitlements = await this.plans.getEntitlements(plan, tx);
            if (subscription.storageUsedBytes + subscription.storageReservedBytes + totalBytes > entitlements.storageLimitBytes) {
              throw new PayloadTooLargeException(getPlanLimitMessage(plan, 'storage'));
            }
            const reservation = await tx.subscription.updateMany({
              where: {
                userId,
                storageUsedBytes: subscription.storageUsedBytes,
                storageReservedBytes: subscription.storageReservedBytes,
              },
              data: { storageReservedBytes: { increment: totalBytes } },
            });
            if (!reservation.count) throw new Error('PERSONAL_BACKUP_RESERVATION_RACE');
          }
          const created = await tx.personalBackupSession.create({
            data: {
              id,
              userId,
              idempotencyKey,
              requestHash,
              status: files.length ? PersonalBackupStatus.QUEUED : PersonalBackupStatus.COMPLETED,
              createdAt: now,
              completedAt: files.length ? null : now,
              scheduledFor,
              reservedBytes: totalBytes,
              files: {
                create: files.map((file) => ({
                  sourceFileId: file.id,
                  sourceObjectKey: file.objectKey,
                  sourceUpdatedAt: file.updatedAt,
                  name: file.originalName,
                  mimeType: file.mimeType,
                  sizeBytes: file.sizeBytes,
                  sourceContentHash: file.contentHash,
                })),
              },
            },
          });
          if (scheduledFor && !files.length) {
            await tx.personalBackupSession.update({
              where: { id: created.id },
              data: { reservedBytes: 0n },
            });
          }
          return created;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        if (!backup) return null;
        return this.sessionResponse(backup);
      } catch (error) {
        if (error instanceof Error && error.message === 'PERSONAL_BACKUP_RESERVATION_RACE') continue;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') continue;
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && scheduledFor) {
          const existing = await this.prisma.personalBackupSession.findFirst({
            where: { userId, scheduledFor },
          });
          if (existing) return this.sessionResponse(existing);
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && idempotencyKey) {
          const existing = await this.prisma.personalBackupSession.findFirst({
            where: { userId, idempotencyKey },
          });
          if (existing) return this.idempotentResponse(existing, requestHash ?? '');
        }
        throw error;
      }
    }
    throw new ConflictException('Storage is busy. Please retry the backup.');
  }

  private async selectEligibleFiles(
    userId: string,
    requestedFileIds: string[] | undefined,
    settings: { includeFileTypes: string[]; includeFolderIds: string[]; includeFileIds: string[] },
  ): Promise<EligibleFile[]> {
    if (requestedFileIds?.length === 0) return [];
    // Explicit POST selections replace the persistent file selection for this
    // run. Folder and type filters continue to constrain both selection modes.
    const selectionIds = requestedFileIds
      ?? (settings.includeFileIds.length ? settings.includeFileIds : undefined);
    const typeFilters: Prisma.StoredFileWhereInput[] = settings.includeFileTypes.map((type) => type.startsWith('.')
      ? { originalName: { endsWith: type, mode: 'insensitive' } }
      : type.endsWith('/*')
        ? { mimeType: { startsWith: type.slice(0, -1), mode: 'insensitive' } }
        : { mimeType: { equals: type, mode: 'insensitive' } });
    const where: Prisma.StoredFileWhereInput = {
      userId,
      workspaceId: null,
      eventId: null,
      deletedAt: null,
      status: StoredFileStatus.READY,
      encrypted: false,
      ...(selectionIds ? { id: { in: selectionIds } } : {}),
      ...(typeFilters.length ? { AND: [{ OR: typeFilters }] } : {}),
    };
    let files: EligibleFile[];
    if (settings.includeFolderIds.length) {
      const selectedFolderIds = Prisma.join(
        settings.includeFolderIds.map((id) => Prisma.sql`${id}::uuid`),
      );
      const selectedFileIds = selectionIds?.length
        ? Prisma.sql`AND file."id" IN (${Prisma.join(selectionIds.map((id) => Prisma.sql`${id}::uuid`))})`
        : Prisma.empty;
      const typeConditions = settings.includeFileTypes.map((type) => {
        const normalized = type.toLowerCase();
        if (normalized.startsWith('.')) {
          return Prisma.sql`LOWER(file."originalName") LIKE ${`%${normalized}`}`;
        }
        if (normalized.endsWith('/*')) {
          return Prisma.sql`LOWER(file."mimeType") LIKE ${`${normalized.slice(0, -1)}%`}`;
        }
        return Prisma.sql`LOWER(file."mimeType") = ${normalized}`;
      });
      const fileTypeCondition = typeConditions.length
        ? Prisma.sql`AND (${Prisma.join(typeConditions, ' OR ')})`
        : Prisma.empty;
      files = await this.prisma.$queryRaw<EligibleFile[]>(Prisma.sql`
        WITH RECURSIVE folder_tree("id") AS (
          SELECT selected."id"
          FROM "Folder" AS selected
          WHERE selected."id" IN (${selectedFolderIds})
            AND selected."userId" = ${userId}::uuid
            AND selected."workspaceId" IS NULL
          UNION
          SELECT child."id"
          FROM "Folder" AS child
          INNER JOIN folder_tree AS parent ON child."parentFolderId" = parent."id"
          WHERE child."userId" = ${userId}::uuid
            AND child."workspaceId" IS NULL
        )
        SELECT file."id", file."objectKey", file."originalName", file."mimeType",
               file."sizeBytes", file."contentHash", file."updatedAt"
        FROM "StoredFile" AS file
        WHERE file."userId" = ${userId}::uuid
          AND file."workspaceId" IS NULL
          AND file."eventId" IS NULL
          AND file."deletedAt" IS NULL
          AND file."status"::text = 'READY'
          AND file."encrypted" = false
          AND file."folderId" IN (SELECT "id" FROM folder_tree)
          ${selectedFileIds}
          ${fileTypeCondition}
        ORDER BY file."createdAt" ASC, file."id" ASC
        LIMIT ${MAX_BACKUP_FILES + 1}
      `);
    } else {
      files = await this.prisma.storedFile.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_BACKUP_FILES + 1,
        select: {
          id: true,
          objectKey: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          contentHash: true,
          updatedAt: true,
        },
      });
    }
    if (requestedFileIds && files.length !== requestedFileIds.length) {
      throw new BadRequestException('One or more files are not eligible for personal backup.');
    }
    const filtered = files.filter((file) => this.matchesFileTypes(file, settings.includeFileTypes));
    if (requestedFileIds && filtered.length !== requestedFileIds.length) {
      throw new BadRequestException('One or more selected files do not match the backup settings.');
    }
    return filtered;
  }

  private matchesFileTypes(file: Pick<EligibleFile, 'originalName' | 'mimeType'>, types: string[]): boolean {
    if (!types.length) return true;
    const extension = path.extname(file.originalName).toLowerCase();
    return types.some((type) => type.startsWith('.')
      ? extension === type
      : type.endsWith('/*')
        ? file.mimeType.toLowerCase().startsWith(type.slice(0, -1))
        : file.mimeType.toLowerCase() === type);
  }

  private async claimAndProcess(id: string): Promise<void> {
    const now = new Date();
    const token = randomUUID();
    const claimed = await this.prisma.personalBackupSession.updateMany({
      where: {
        id,
        OR: [
          { status: PersonalBackupStatus.QUEUED },
          { status: PersonalBackupStatus.RUNNING, leaseUntil: { lte: now } },
        ],
      },
      data: {
        status: PersonalBackupStatus.RUNNING,
        leaseToken: token,
        leaseUntil: new Date(now.getTime() + LEASE_MS),
        error: null,
      },
    });
    if (!claimed.count) return;
    const pending = await this.prisma.personalBackupItem.findMany({
      where: { backupId: id, status: PersonalBackupItemStatus.PENDING },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    let sessionUserId: string | undefined;
    const sourceFileIds = [...new Set(pending.map((item) => item.sourceFileId))];
    let sourcesById = new Map<string, { id: string; objectKey: string; sizeBytes: bigint; contentHash: string | null }>();
    let batchReadFailed = false;
    if (pending.length) {
      try {
        sessionUserId = (await this.prisma.personalBackupSession.findUniqueOrThrow({
          where: { id },
          select: { userId: true },
        })).userId;
        const sources = await this.prisma.storedFile.findMany({
          where: {
            id: { in: sourceFileIds },
            userId: sessionUserId,
            workspaceId: null,
            eventId: null,
            deletedAt: null,
            status: StoredFileStatus.READY,
            encrypted: false,
          },
          select: { id: true, objectKey: true, sizeBytes: true, contentHash: true },
        });
        sourcesById = new Map(sources.map((source) => [source.id, source]));
      } catch {
        // Keep per-item failure handling if the batched lookup is unavailable.
        batchReadFailed = true;
      }
    }
    for (const item of pending) {
      try {
        const userId = sessionUserId ?? (await this.prisma.personalBackupSession.findUniqueOrThrow({
          where: { id },
          select: { userId: true },
        })).userId;
        sessionUserId = userId;
        const source = batchReadFailed
          ? await this.findEligibleSourceFile(userId, item)
          : sourcesById.get(item.sourceFileId);
        if (!source || source.objectKey !== item.sourceObjectKey || source.sizeBytes !== item.sizeBytes) {
          throw new ConflictException('Source file is no longer eligible.');
        }
        await this.copySnapshotItem(id, token, item, userId, source);
      } catch (error) {
        this.logger.warn(`Personal backup item ${item.id} failed (${error instanceof Error ? error.name : 'unknown error'}).`);
        await this.failItem(id, token, item.id, 'Source file changed, is unavailable, or could not be copied.');
      }
    }
    await this.finishSession(id, token);
  }

  private findEligibleSourceFile(
    userId: string,
    item: { sourceFileId: string; sourceObjectKey: string; sizeBytes: bigint },
  ) {
    return this.prisma.storedFile.findFirst({
      where: {
        id: item.sourceFileId,
        userId,
        workspaceId: null,
        eventId: null,
        deletedAt: null,
        status: StoredFileStatus.READY,
        encrypted: false,
        objectKey: item.sourceObjectKey,
        sizeBytes: item.sizeBytes,
      },
      select: { id: true, objectKey: true, sizeBytes: true, contentHash: true },
    });
  }

  private async copySnapshotItem(
    backupId: string,
    token: string,
    item: {
      id: string;
      sourceFileId: string;
      sourceObjectKey: string;
      sourceContentHash: string | null;
      name: string;
      mimeType: string;
      sizeBytes: bigint;
      objectKey: string | null;
    },
    userId: string,
    source: { id: string; objectKey: string; sizeBytes: bigint; contentHash: string | null },
  ): Promise<void> {
    const objectKey = item.objectKey ?? `personal-backups/${backupId}/${item.id}/${randomUUID()}`;
    const registered = await this.prisma.personalBackupItem.updateMany({
      where: { id: item.id, backupId, status: PersonalBackupItemStatus.PENDING },
      data: { objectKey },
    });
    if (!registered.count) return;
    await this.prisma.personalBackupSession.updateMany({
      where: { id: backupId, status: PersonalBackupStatus.RUNNING, leaseToken: token },
      data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
    });

    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'personal-backup-copy-'));
    const tempPath = path.join(tempDir, 'snapshot');
    try {
      const sourceObject = await this.objects.get(source.objectKey);
      const digest = createHash('sha256');
      let actualSize = 0n;
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          actualSize += BigInt(chunk.length);
          digest.update(chunk);
          callback(null, chunk);
        },
      });
      await pipeline(sourceObject.body, meter, createWriteStream(tempPath, { flags: 'wx' }));
      const contentHash = digest.digest('hex');
      if (actualSize !== item.sizeBytes || (source.contentHash && source.contentHash !== contentHash)
        || (item.sourceContentHash && item.sourceContentHash !== contentHash)) {
        throw new ConflictException('Source bytes changed during the backup.');
      }
      const copiedHash = await this.objects.putAndHash(objectKey, {
        path: tempPath,
        size: Number(item.sizeBytes),
      }, item.mimeType, { allowEmpty: true });
      if (copiedHash !== contentHash) throw new ConflictException('Backup copy integrity check failed.');

      await this.prisma.$transaction(async (tx) => {
        const ownsLease = await tx.personalBackupSession.findFirst({
          where: { id: backupId, status: PersonalBackupStatus.RUNNING, leaseToken: token },
          select: { id: true },
        });
        if (!ownsLease) throw new ConflictException('Backup processing lease expired.');
        const finalized = await tx.personalBackupItem.updateMany({
          where: { id: item.id, backupId, status: PersonalBackupItemStatus.PENDING, objectKey },
          data: { status: PersonalBackupItemStatus.COMPLETED, contentHash, error: null },
        });
        if (!finalized.count) return;
        await tx.personalBackupSession.update({
          where: { id: backupId },
          data: { fileCount: { increment: 1 }, sizeBytes: { increment: item.sizeBytes }, reservedBytes: { decrement: item.sizeBytes } },
        });
        const quota = await tx.subscription.updateMany({
          where: { userId, storageReservedBytes: { gte: item.sizeBytes } },
          data: { storageReservedBytes: { decrement: item.sizeBytes }, storageUsedBytes: { increment: item.sizeBytes } },
        });
        if (!quota.count) throw new Error('PERSONAL_BACKUP_RESERVATION_LOST');
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  private async failItem(backupId: string, token: string, itemId: string, message: string): Promise<void> {
    const item = await this.prisma.personalBackupItem.findFirst({
      where: { id: itemId, backupId, status: PersonalBackupItemStatus.PENDING },
      select: { sizeBytes: true, objectKey: true },
    });
    if (!item) return;
    await this.prisma.$transaction(async (tx) => {
      const owned = await tx.personalBackupSession.findFirst({
        where: { id: backupId, status: PersonalBackupStatus.RUNNING, leaseToken: token },
        select: { userId: true },
      });
      if (!owned) return;
      const failed = await tx.personalBackupItem.updateMany({
        where: { id: itemId, backupId, status: PersonalBackupItemStatus.PENDING },
        data: { status: PersonalBackupItemStatus.FAILED, error: message },
      });
      if (!failed.count) return;
      await tx.personalBackupSession.update({
        where: { id: backupId },
        data: { reservedBytes: { decrement: item.sizeBytes } },
      });
      const released = await tx.subscription.updateMany({
        where: { userId: owned.userId, storageReservedBytes: { gte: item.sizeBytes } },
        data: { storageReservedBytes: { decrement: item.sizeBytes } },
      });
      if (!released.count) throw new Error('PERSONAL_BACKUP_RESERVATION_LOST');
    });
    if (item.objectKey) {
      try {
        await this.objects.delete(item.objectKey);
        await this.prisma.personalBackupItem.updateMany({
          where: { id: itemId, backupId, status: PersonalBackupItemStatus.FAILED, objectKey: item.objectKey },
          data: { objectKey: null },
        });
      } catch {
        this.logger.error(`Could not clean failed personal backup object for item ${itemId}.`);
      }
    }
  }

  private async finishSession(id: string, token: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.personalBackupSession.findFirst({
        where: { id, status: PersonalBackupStatus.RUNNING, leaseToken: token },
        select: { userId: true, reservedBytes: true },
      });
      if (!session) return;
      const pendingCount = await tx.personalBackupItem.count({
        where: { backupId: id, status: PersonalBackupItemStatus.PENDING },
      });
      if (pendingCount) {
        await tx.personalBackupSession.update({
          where: { id },
          data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
        });
        return;
      }
      const failures = await tx.personalBackupItem.count({
        where: { backupId: id, status: PersonalBackupItemStatus.FAILED },
      });
      if (session.reservedBytes > 0n) {
        await tx.subscription.updateMany({
          where: { userId: session.userId, storageReservedBytes: { gte: session.reservedBytes } },
          data: { storageReservedBytes: { decrement: session.reservedBytes } },
        });
      }
      await tx.personalBackupSession.update({
        where: { id },
        data: {
          status: failures ? PersonalBackupStatus.FAILED : PersonalBackupStatus.COMPLETED,
          completedAt: new Date(),
          error: failures ? `${failures} file${failures === 1 ? '' : 's'} could not be backed up.` : null,
          reservedBytes: 0n,
          leaseToken: null,
          leaseUntil: null,
        },
      });
      const settings = await tx.personalBackupSettings.findUnique({
        where: { userId: session.userId },
        select: { notificationsEnabled: true },
      });
      if (settings?.notificationsEnabled) {
        const status = failures ? 'failed' : 'completed';
        await tx.notification.create({
          data: {
            userId: session.userId,
            type: failures ? 'PERSONAL_BACKUP_FAILED' : 'PERSONAL_BACKUP_COMPLETED',
            message: failures
              ? `Backup finished with ${failures} file${failures === 1 ? '' : 's'} that could not be protected.`
              : 'Your personal backup is ready.',
            metadata: { backupId: id },
            sourceKey: `personal-backup:${id}:${status}`,
          },
        });
      }
    });
  }

  private async enqueueScheduledBackups(): Promise<void> {
    const due = await this.prisma.personalBackupSettings.findMany({
      where: { mode: 'automatic', nextBackupAt: { lte: new Date() } },
      orderBy: { nextBackupAt: 'asc' },
      take: 20,
    });
    for (const settings of due) {
      try {
        await this.queueBackup(settings.userId, undefined, settings, settings.nextBackupAt);
      } catch (error) {
        this.logger.error(`Could not queue scheduled backup for user ${settings.userId}: ${error instanceof Error ? error.message : 'unknown error'}`);
        await this.recordScheduledFailure(settings, error);
      }
    }
  }

  private async recordScheduledFailure(
    settings: { userId: string; frequency: string; nextBackupAt: Date | null },
    _error: unknown,
  ): Promise<void> {
    if (!settings.nextBackupAt) return;
    const scheduledFor = settings.nextBackupAt;
    try {
      await this.prisma.$transaction(async (tx) => {
        const advanced = await tx.personalBackupSettings.updateMany({
          where: { userId: settings.userId, mode: 'automatic', nextBackupAt: scheduledFor },
          data: { nextBackupAt: this.nextScheduledDate(settings.frequency, scheduledFor, new Date()) },
        });
        if (!advanced.count) return;
        const failed = await tx.personalBackupSession.create({
          data: {
            id: randomUUID(),
            userId: settings.userId,
            scheduledFor,
            status: PersonalBackupStatus.FAILED,
            completedAt: new Date(),
            error: 'The scheduled backup could not be queued. Check available storage and try a manual backup.',
          },
        });
        const preferences = await tx.personalBackupSettings.findUnique({
          where: { userId: settings.userId },
          select: { notificationsEnabled: true },
        });
        if (preferences?.notificationsEnabled) {
          await tx.notification.create({
            data: {
              userId: settings.userId,
              type: 'PERSONAL_BACKUP_FAILED',
              message: 'A scheduled personal backup could not be queued. Check available storage and try a manual backup.',
              metadata: { backupId: failed.id },
              sourceKey: `personal-backup:${failed.id}:failed`,
            },
          });
        }
      });
    } catch (error) {
      this.logger.error(`Could not record scheduled backup failure for user ${settings.userId}: ${error instanceof Error ? error.name : 'unknown error'}`);
    }
  }

  private async cleanupExpiredBackups(): Promise<void> {
    const expiredIds = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT backup."id"
      FROM "PersonalBackupSession" AS backup
      LEFT JOIN "PersonalBackupSettings" AS backup_settings
        ON backup_settings."userId" = backup."userId"
      WHERE backup."status"::text IN ('COMPLETED', 'FAILED')
        AND backup."completedAt" IS NOT NULL
        AND backup."completedAt" <= CURRENT_TIMESTAMP
          - (COALESCE(backup_settings."retentionDays", 30) * INTERVAL '1 day')
      ORDER BY backup."completedAt" ASC, backup."id" ASC
      LIMIT ${RETENTION_BATCH_SIZE}
    `);
    if (!expiredIds.length) return;

    const candidates = await this.prisma.personalBackupSession.findMany({
      where: {
        id: { in: expiredIds.map(({ id }) => id) },
        status: { in: [PersonalBackupStatus.COMPLETED, PersonalBackupStatus.FAILED] },
        completedAt: { not: null },
      },
      include: {
        files: { select: { objectKey: true } },
        user: { select: { personalBackupSettings: { select: { retentionDays: true } } } },
      },
    });
    const candidatesById = new Map(candidates.map((candidate) => [candidate.id, candidate]));
    for (const { id } of expiredIds) {
      const backup = candidatesById.get(id);
      if (!backup || !backup.completedAt) continue;
      const retentionDays = backup.user.personalBackupSettings?.retentionDays ?? 30;
      // Re-check the policy in case it changed after the SQL candidate query.
      if (backup.completedAt.getTime() > Date.now() - retentionDays * 86_400_000) continue;
      let cleaned = true;
      for (const item of backup.files) {
        if (!item.objectKey) continue;
        try {
          await this.objects.delete(item.objectKey);
        } catch {
          cleaned = false;
          this.logger.error(`Could not delete expired personal backup object in backup ${backup.id}.`);
          break;
        }
      }
      if (!cleaned) continue;
      await this.prisma.$transaction(async (tx) => {
        const deleted = await tx.personalBackupSession.deleteMany({
          where: { id: backup.id, userId: backup.userId, status: { in: [PersonalBackupStatus.COMPLETED, PersonalBackupStatus.FAILED] } },
        });
        if (!deleted.count || backup.sizeBytes === 0n) return;
        const released = await tx.subscription.updateMany({
          where: { userId: backup.userId, storageUsedBytes: { gte: backup.sizeBytes } },
          data: { storageUsedBytes: { decrement: backup.sizeBytes } },
        });
        if (!released.count) throw new Error('PERSONAL_BACKUP_STORAGE_ACCOUNTING_ERROR');
      });
    }
  }

  private async ensureSettings(userId: string) {
    return this.prisma.personalBackupSettings.upsert({
      where: { userId },
      create: { userId },
      update: {},
    });
  }

  private settingsResponse(settings: {
    mode: string;
    frequency: string;
    retentionDays: number;
    includeFileTypes: string[];
    includeFolderIds: string[];
    includeFileIds: string[];
    notificationsEnabled: boolean;
    nextBackupAt?: Date | null;
  }) {
    return {
      mode: settings.mode,
      frequency: settings.frequency,
      retentionDays: settings.retentionDays,
      includeFileTypes: settings.includeFileTypes,
      includeFolderIds: settings.includeFolderIds,
      includeFileIds: settings.includeFileIds,
      notificationsEnabled: settings.notificationsEnabled,
      nextBackupAt: settings.nextBackupAt?.toISOString() ?? null,
    };
  }

  private isSafePreviewType(mimeType: string): boolean {
    return /^(?:image\/(?:jpeg|png|gif|webp|avif)|application\/pdf|text\/plain|audio\/(?:mpeg|ogg|wav|webm)|video\/(?:mp4|ogg|webm))$/i.test(mimeType);
  }

  private sessionResponse(session: {
    id: string;
    status: PersonalBackupStatus;
    createdAt: Date;
    completedAt: Date | null;
    fileCount: number;
    sizeBytes: bigint;
    error: string | null;
  }) {
    return {
      id: session.id,
      status: session.status.toLowerCase() as 'queued' | 'running' | 'completed' | 'failed',
      createdAt: session.createdAt.toISOString(),
      completedAt: session.completedAt?.toISOString() ?? null,
      fileCount: session.fileCount,
      sizeBytes: session.sizeBytes.toString(),
      error: session.error,
    };
  }

  private idempotentResponse(
    session: { requestHash: string | null } & Parameters<PersonalBackupService['sessionResponse']>[0],
    requestHash: string,
  ) {
    if (session.requestHash !== requestHash) {
      throw new ConflictException('This Idempotency-Key was already used for a different backup request.');
    }
    return this.sessionResponse(session);
  }

  private async getOccupiedRestoreNames(userId: string, folderId: string | null): Promise<Set<string>> {
    const folderKey = folderId ?? 'root';
    await this.prisma.personalBackupRestoreReservation.deleteMany({
      where: { userId, expiresAt: { lte: new Date() } },
    });
    const [names, reservations] = await Promise.all([
      this.prisma.storedFile.findMany({
        where: { userId, workspaceId: null, folderId, deletedAt: null },
        select: { originalName: true },
      }),
      this.prisma.personalBackupRestoreReservation.findMany({
        where: { userId, folderKey },
        select: { name: true },
      }),
    ]);
    return new Set([
      ...names.map(({ originalName }) => originalName.toLocaleLowerCase()),
      ...reservations.map(({ name }) => name.toLocaleLowerCase()),
    ]);
  }

  private async reserveRestoredName(
    userId: string,
    folderId: string | null,
    original: string,
    occupied: Set<string>,
  ): Promise<{ id: string; name: string }> {
    const folderKey = folderId ?? 'root';
    const leaf = original.replace(/\\/g, '/').split('/').pop()?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
    const safeName = leaf || 'restored-file';
    const dot = safeName.lastIndexOf('.');
    const stem = dot > 0 ? safeName.slice(0, dot) : safeName;
    const extension = dot > 0 ? safeName.slice(dot) : '';
    for (let suffix = 1; suffix <= 10_000; suffix += 1) {
      const candidate = occupied.has(safeName.toLocaleLowerCase())
        ? `${stem.slice(0, Math.max(1, 255 - extension.length - String(suffix).length - 12))} (restored ${suffix})${extension}`
        : safeName;
      if (occupied.has(candidate.toLocaleLowerCase())) continue;
      try {
        const reservation = await this.prisma.personalBackupRestoreReservation.create({
          data: {
            userId,
            folderKey,
            name: candidate,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
          select: { id: true, name: true },
        });
        occupied.add(candidate.toLocaleLowerCase());
        return reservation;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          occupied.add(candidate.toLocaleLowerCase());
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Could not generate an available restored file name.');
  }

  private advanceDate(from: Date, frequency: string): Date {
    const next = new Date(from);
    if (frequency === 'daily') next.setUTCDate(next.getUTCDate() + 1);
    else if (frequency === 'monthly') {
      const day = next.getUTCDate();
      next.setUTCDate(1);
      next.setUTCMonth(next.getUTCMonth() + 1);
      const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
      next.setUTCDate(Math.min(day, lastDay));
    }
    else next.setUTCDate(next.getUTCDate() + 7);
    return next;
  }

  private nextScheduledDate(frequency: string, scheduledFor: Date, now: Date): Date {
    let next = this.advanceDate(scheduledFor, frequency);
    for (let count = 0; next <= now && count < 10_000; count += 1) {
      next = this.advanceDate(next, frequency);
    }
    return next;
  }
}
