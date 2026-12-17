import { randomUUID } from 'node:crypto';
import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { FolderPermissionEffect, Prisma, StoredFileStatus, WorkspaceMemberStatus, WorkspaceRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import {
  assertInitialDocumentExtension,
  assertSameFileExtension,
  hashUploadInput,
  isUploadInput,
  MAX_STORED_FILE_VERSIONS,
  UploadInput,
} from '../storage/storage.service';
import { WorkspacesService } from './workspaces.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { assertPlanFileSize, getPlanLimitMessage } from '../subscriptions/plan-entitlements';
import { WorkspaceSubscriptionService } from '../subscriptions/workspace-subscription.service';
import { assertFileIfMatch, fileEtag, throwFilePreconditionFailed } from '../storage/file-etag';

const RESERVATION_TTL_MS = 60 * 60 * 1000;

@Injectable()
export class WorkspaceStorageService {
  private readonly logger = new Logger(WorkspaceStorageService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly objects: ObjectStorageService,
    private readonly workspaces: WorkspacesService,
    private readonly plans: PlanCatalogueService,
    private readonly workspaceSubscriptions: WorkspaceSubscriptionService,
  ) {}

  private name(input: string) {
    const leaf = input.replace(/\\/g, '/').split('/').pop() ?? '';
    return leaf.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255) || 'upload';
  }

  private async allowedFolder(workspaceId: string, userId: string, folderId: string, permission: string) {
    return this.workspaces.authorizeFolder(workspaceId, userId, folderId, permission);
  }

  async list(workspaceId: string, userId: string, folderId?: string) {
    const snapshot = await this.workspaces.folderAccessSnapshot(
      workspaceId,
      userId,
      ['viewFolder', 'viewFiles'],
      true,
      folderId,
    );
    const member = snapshot.member;
    const isAdministrator = member.role === WorkspaceRole.OWNER || member.role === WorkspaceRole.ADMIN;
    const visibleFolderIds = snapshot.accessibleFolderIds.get('viewFolder')!;
    const visibleFileFolderIds = snapshot.accessibleFolderIds.get('viewFiles')!;
    if (folderId && !visibleFolderIds.has(folderId)) throw new NotFoundException('Folder not found');
    const candidateFolders = snapshot.folders.filter((folder) =>
      folderId
        ? folder.parentFolderId === folderId
        : isAdministrator
          ? folder.parentFolderId === null
          : true);
    const files = isAdministrator || (folderId && visibleFileFolderIds.has(folderId))
      ? await this.prisma.storedFile.findMany({
        where: { workspaceId, folderId: folderId ?? null, status: StoredFileStatus.READY },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          objectKey: true,
          userId: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          folderId: true,
          createdAt: true,
          initialContentDraft: true,
        },
      })
      : [];
    const visibleFolders: typeof candidateFolders = [];
    for (const folder of candidateFolders) {
      if (!visibleFolderIds.has(folder.id)) continue;
      if (!folderId && !isAdministrator && folder.parentFolderId) {
        if (visibleFolderIds.has(folder.parentFolderId)) continue;
        visibleFolders.push({ ...folder, parentFolderId: null });
        continue;
      }
      visibleFolders.push(folder);
    }
    return {
      workspaceId, folderId: folderId ?? null, folders: visibleFolders,
      files: files.map(({ objectKey, originalName, sizeBytes, userId: uploaderId, initialContentDraft, ...file }) => ({
        ...file,
        ...(initialContentDraft && uploaderId === userId ? { initialContentDraft: true } : {}),
        name: originalName,
        sizeBytes: sizeBytes.toString(),
        etag: fileEtag(objectKey),
      })),
    };
  }

  async listUnindexed(workspaceId: string, userId: string) {
    const snapshot = await this.workspaces.folderAccessSnapshot(workspaceId, userId, ['downloadFiles']);
    const member = snapshot.member;
    const isAdministrator = member.role === WorkspaceRole.OWNER || member.role === WorkspaceRole.ADMIN;
    const visibleFolderIds = isAdministrator
      ? undefined
      : [...snapshot.accessibleFolderIds.get('downloadFiles')!];

    if (visibleFolderIds?.length === 0) return [];

    const files = await this.prisma.storedFile.findMany({
      where: {
        workspaceId,
        status: StoredFileStatus.READY,
        deletedAt: null,
        ocrText: null,
        ...(visibleFolderIds
          ? { folderId: { in: visibleFolderIds } }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
    });
    return files.map(({ id, originalName, mimeType, sizeBytes }) => ({
      id,
      name: originalName,
      mimeType,
      sizeBytes: sizeBytes.toString(),
    }));
  }

  async recentFiles(workspaceId: string, userId: string) {
    const snapshot = await this.workspaces.folderAccessSnapshot(workspaceId, userId, ['viewFiles']);
    const member = snapshot.member;
    const isAdministrator = member.role === WorkspaceRole.OWNER || member.role === WorkspaceRole.ADMIN;
    const visibleFolderIds = isAdministrator
      ? undefined
      : [...snapshot.accessibleFolderIds.get('viewFiles')!];

    if (visibleFolderIds?.length === 0) return { workspaceId, files: [] };

    const files = await this.prisma.storedFile.findMany({
      where: {
        workspaceId,
        status: StoredFileStatus.READY,
        deletedAt: null,
        ...(visibleFolderIds ? { folderId: { in: visibleFolderIds } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        originalName: true,
        sizeBytes: true,
        createdAt: true,
        folderId: true,
        mimeType: true,
      },
    });

    return {
      workspaceId,
      files: files.map(({ id, originalName, sizeBytes, createdAt, folderId, mimeType }) => ({
        id,
        name: originalName,
        sizeBytes: sizeBytes.toString(),
        createdAt,
        folderId,
        mimeType,
      })),
    };
  }

  async setOcrText(workspaceId: string, userId: string, fileId: string, text: string) {
    const file = await this.authorizedFile(workspaceId, userId, fileId, 'viewFiles');
    const updated = await this.prisma.storedFile.updateMany({
      where: {
        id: fileId,
        workspaceId,
        folderId: file.folderId,
        status: StoredFileStatus.READY,
      },
      data: { ocrText: text },
    });
    if (!updated.count) throw new NotFoundException('File not found');
    return { id: fileId, characterCount: text.length };
  }

  async search(workspaceId: string, userId: string, query: string) {
    const term = query.trim();
    if (!term) throw new BadRequestException('Search query cannot be empty');
    const snapshot = await this.workspaces.folderAccessSnapshot(
      workspaceId,
      userId,
      ['viewFiles', 'downloadFiles'],
    );
    const member = snapshot.member;
    const isAdministrator = member.role === WorkspaceRole.OWNER || member.role === WorkspaceRole.ADMIN;
    const visibleFolderIds = isAdministrator
      ? undefined
      : [...snapshot.accessibleFolderIds.get('viewFiles')!];
    const downloadableFolderIds = isAdministrator
      ? undefined
      : [...snapshot.accessibleFolderIds.get('downloadFiles')!];
    const files = visibleFolderIds?.length === 0
      ? []
      : await this.prisma.storedFile.findMany({
        where: {
          workspaceId,
          status: StoredFileStatus.READY,
          deletedAt: null,
          ...(visibleFolderIds ? { folderId: { in: visibleFolderIds } } : {}),
          OR: [
            { originalName: { contains: term, mode: 'insensitive' } },
            { ocrText: { contains: term, mode: 'insensitive' } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          originalName: true,
          ocrText: true,
          mimeType: true,
          sizeBytes: true,
          folderId: true,
          createdAt: true,
          isFavorite: true,
        },
      });

    return {
      workspaceId,
      files: files.map(({ id, originalName, ocrText, mimeType, sizeBytes, folderId, createdAt, isFavorite }) => ({
        id,
        name: originalName,
        mimeType,
        sizeBytes: sizeBytes.toString(),
        folderId,
        createdAt,
        isFavorite,
        canDownload: isAdministrator || Boolean(folderId && downloadableFolderIds?.includes(folderId)),
        matchedBy: originalName.toLocaleLowerCase().includes(term.toLocaleLowerCase()) ? 'name' : 'content',
      })),
    };
  }

  async getFolder(workspaceId: string, userId: string, folderId: string) {
    await this.allowedFolder(workspaceId, userId, folderId, 'viewFolder');
    return this.prisma.folder.findFirst({
      where: { id: folderId, workspaceId },
      select: { id: true, name: true, parentFolderId: true, createdAt: true },
    });
  }

  async createFolder(
    workspaceId: string,
    userId: string,
    name: string,
    parentFolderId?: string,
    memberIds: string[] = [],
  ) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    const membership = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    if (parentFolderId) await this.allowedFolder(workspaceId, userId, parentFolderId, 'createSubfolders');
    else if (membership.role !== WorkspaceRole.OWNER && membership.role !== WorkspaceRole.ADMIN) {
      throw new NotFoundException('Folder not found');
    }
    if (memberIds.length && membership.role !== WorkspaceRole.OWNER && membership.role !== WorkspaceRole.ADMIN) {
      throw new NotFoundException('Folder not found');
    }
    const uniqueMemberIds = [...new Set(memberIds)];
    if (uniqueMemberIds.length !== memberIds.length) throw new BadRequestException('Team members can only be assigned once');
    const normalized = name.trim();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const folder = await tx.folder.create({
          data: { workspaceId, userId, name: normalized, parentFolderId: parentFolderId ?? null },
          select: { id: true, name: true, parentFolderId: true, createdAt: true },
        });
        const assignedMembers = uniqueMemberIds.length
          ? await tx.workspaceMember.findMany({
            where: {
              id: { in: uniqueMemberIds },
              workspaceId,
              status: WorkspaceMemberStatus.ACTIVE,
              role: { in: [WorkspaceRole.MANAGER, WorkspaceRole.STAFF] },
            },
            select: { id: true, userId: true },
          })
          : [];
        if (assignedMembers.length !== uniqueMemberIds.length) {
          throw new NotFoundException('One or more selected team members are not eligible');
        }
        if (assignedMembers.length) {
          const permissionKeys = ['viewFolder', 'viewFiles', 'downloadFiles', 'uploadFiles', 'createSubfolders'];
          await tx.folderPermission.createMany({
            data: assignedMembers.map((member) => ({
              workspaceId,
              folderId: folder.id,
              memberId: member.id,
              effect: FolderPermissionEffect.GRANT,
              permissionKeys,
              inherit: true,
              createdById: userId,
              updatedById: userId,
            })),
          });
          await tx.notification.createMany({
            data: assignedMembers.map((member) => ({
              workspaceId,
              userId: member.userId,
              type: 'FOLDER_ACCESS_GRANTED',
              message: `You have view, download, and upload access to the “${folder.name}” folder`,
              metadata: { folderId: folder.id } satisfies Prisma.InputJsonValue,
            })),
          });
        }
        await tx.auditLog.create({
          data: {
            workspaceId,
            actorId: userId,
            action: 'FOLDER_CREATED',
            targetType: 'Folder',
            targetId: folder.id,
            metadata: {
              parentFolderId: parentFolderId ?? null,
              assignedMemberIds: assignedMembers.map((member) => member.id),
            } satisfies Prisma.InputJsonValue,
          },
        });
        return folder;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('A folder with that name already exists here');
      }
      throw error;
    }
  }

  async renameFolder(workspaceId: string, userId: string, folderId: string, name: string) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    await this.allowedFolder(workspaceId, userId, folderId, 'renameFolders');
    const updated = await this.prisma.folder.update({
      where: { id: folderId }, data: { name: name.trim() },
      select: { id: true, name: true, parentFolderId: true, createdAt: true },
    });
    await this.audit(workspaceId, userId, 'FOLDER_RENAMED', 'Folder', folderId);
    return updated;
  }

  async deleteFolder(workspaceId: string, userId: string, folderId: string) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    await this.allowedFolder(workspaceId, userId, folderId, 'manageContents');
    await this.prisma.$transaction(async (tx) => {
      const [children, files] = await Promise.all([
        tx.folder.count({ where: { workspaceId, parentFolderId: folderId } }),
        tx.storedFile.count({ where: { workspaceId, folderId } }),
      ]);
      if (children || files) throw new ConflictException('Move or remove the folder contents before deleting this folder');
      const deleted = await tx.folder.deleteMany({ where: { id: folderId, workspaceId } });
      if (!deleted.count) throw new NotFoundException('Folder not found');
      await tx.auditLog.create({ data: { workspaceId, actorId: userId, action: 'FOLDER_DELETED', targetType: 'Folder', targetId: folderId } });
    });
  }

  private async reserve(
    workspaceId: string,
    uploaderId: string,
    ownerId: string,
    folderId: string | undefined,
    size: bigint,
    requiredFeature?: 'canEditDocuments' | 'canScanDocuments',
    initialContentDraft = false,
    scanSourceFileId?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (folderId) {
        const folder = await tx.folder.findFirst({ where: { id: folderId, workspaceId }, select: { id: true } });
        if (!folder) throw new NotFoundException('Folder not found');
      }
      if (scanSourceFileId) {
        const source = await tx.storedFile.findFirst({
          where: {
            id: scanSourceFileId,
            workspaceId,
            status: StoredFileStatus.READY,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!source) throw new NotFoundException('Source scan file not found');
      }
      const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
      if (!workspace) throw new NotFoundException('Workspace not found');
      const subscription = await tx.subscription.findUnique({ where: { userId: ownerId } });
      if (!subscription) throw new NotFoundException('Subscription not found');
      const plan = await this.plans.currentPlan(subscription, tx);
      const entitlements = await this.plans.getEntitlements(plan, tx);
      if (requiredFeature) {
        await this.plans.requireFeature(plan, requiredFeature, tx);
      }
      if (
        workspace.storageUsedBytes + workspace.storageReservedBytes + size
        > entitlements.storageLimitBytes
      ) {
        throw new PayloadTooLargeException(getPlanLimitMessage(plan, 'storage'));
      }
      const changed = await tx.workspace.updateMany({
        where: {
          id: workspace.id, storageUsedBytes: workspace.storageUsedBytes,
          storageReservedBytes: workspace.storageReservedBytes,
        },
        data: { storageReservedBytes: { increment: size } },
      });
      if (!changed.count) throw new ConflictException('Storage is busy. Please retry the upload.');
      return tx.storedFile.create({
        data: {
          workspaceId, userId: uploaderId, folderId: folderId ?? null,
          objectKey: `${ownerId}/workspaces/${workspaceId}/${randomUUID()}`, originalName: 'pending',
          mimeType: 'application/octet-stream', sizeBytes: size, status: StoredFileStatus.UPLOADING,
          initialContentDraft, scanSourceFileId: scanSourceFileId ?? null,
        },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private async cleanExpiredReservations(workspaceId: string) {
    const cutoff = new Date(Date.now() - RESERVATION_TTL_MS);
    const stale = await this.prisma.storedFile.findMany({
      where: {
        workspaceId, status: { in: [StoredFileStatus.UPLOADING, StoredFileStatus.DELETING] },
        createdAt: { lt: cutoff },
      },
      select: { id: true, objectKey: true, status: true },
    });
    const claimedCandidates = [];
    for (const candidate of stale) {
      const claimed = await this.prisma.storedFile.updateMany({
        where: { id: candidate.id, workspaceId, status: candidate.status, createdAt: { lt: cutoff } },
        data: { status: StoredFileStatus.DELETING },
      });
      if (!claimed.count) continue;
      claimedCandidates.push(candidate);
    }
    if (!claimedCandidates.length) return;

    let versionRows: Array<{ storedFileId: string; objectKey: string; sizeBytes: bigint }>;
    try {
      versionRows = await this.prisma.storedFileVersion.findMany({
        where: { storedFileId: { in: claimedCandidates.map(({ id }) => id) } },
        select: { storedFileId: true, objectKey: true, sizeBytes: true },
      });
    } catch {
      // Rows remain in DELETING and can be retried by the next cleanup pass.
      return;
    }
    const versionsByFile = new Map<string, typeof versionRows>();
    for (const version of versionRows) {
      const versions = versionsByFile.get(version.storedFileId) ?? [];
      versions.push(version);
      versionsByFile.set(version.storedFileId, versions);
    }

    for (const candidate of claimedCandidates) {
      try {
        const versions = versionsByFile.get(candidate.id) ?? [];
        for (const version of versions) await this.objects.delete(version.objectKey);
        await this.objects.delete(candidate.objectKey);
        await this.prisma.$transaction(async (tx) => {
          const current = await tx.storedFile.findFirst({
            where: { id: candidate.id, workspaceId, status: StoredFileStatus.DELETING },
          });
          if (!current) return;
          const totalBytes = current.sizeBytes + versions.reduce((total, version) => total + version.sizeBytes, 0n);
          const field = current.quotaReserved ? 'storageReservedBytes' : 'storageUsedBytes';
          const counter = await tx.workspace.updateMany({
            where: { id: workspaceId, [field]: { gte: totalBytes } },
            data: { [field]: { decrement: totalBytes } },
          });
          if (!counter.count) throw new Error('Workspace storage counter is inconsistent during recovery');
          await tx.storedFile.delete({ where: { id: current.id } });
        });
      } catch {
        // Keep the reservation charged until both the object and database row are reconciled.
      }
    }
  }

  async upload(
    workspaceId: string,
    userId: string,
    file: UploadInput,
    folderId?: string,
    requiredFeature?: 'canEditDocuments' | 'canScanDocuments',
    systemGenerated = false,
    initialContentDraft = false,
    scanSourceFileId?: string,
  ) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    if (!isUploadInput(file)) {
      throw new BadRequestException('The uploaded file is invalid');
    }
    if (file.size < 1) throw new PayloadTooLargeException('Empty files are not supported');
    if (initialContentDraft) assertInitialDocumentExtension(file.originalname);
    const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    const uploaderSubscription = await this.prisma.subscription.findUnique({ where: { userId } });
    if (!uploaderSubscription) throw new NotFoundException('Subscription not found');
    const uploaderPlan = await this.plans.currentPlan(uploaderSubscription);
    assertPlanFileSize(uploaderPlan, file.size);
    if (folderId && !systemGenerated) await this.allowedFolder(workspaceId, userId, folderId, 'uploadFiles');
    else if (!systemGenerated && member.role !== WorkspaceRole.OWNER && member.role !== WorkspaceRole.ADMIN) throw new NotFoundException('Folder not found');
    await this.objects.assertConfigured();
    const ownerId = member.workspace.ownerUserId;
    const size = BigInt(file.size);
    await this.cleanExpiredReservations(workspaceId);
    const reservation = await this.reserve(
      workspaceId,
      userId,
      ownerId,
      folderId,
      size,
      requiredFeature,
      initialContentDraft,
      scanSourceFileId,
    );
    const originalName = this.name(file.originalname);
    const mimeType = (file.mimetype || 'application/octet-stream').slice(0, 255);
    try {
      await this.objects.put(reservation.objectKey, file.buffer ?? file, mimeType);
      return await this.prisma.$transaction(async (tx) => {
        const finalized = await tx.storedFile.updateMany({
          where: { id: reservation.id, workspaceId, status: StoredFileStatus.UPLOADING, createdAt: { gte: new Date(Date.now() - RESERVATION_TTL_MS) } },
          data: { originalName, mimeType, status: StoredFileStatus.READY, quotaReserved: false },
        });
        if (!finalized.count) throw new ConflictException('Upload reservation expired; please retry');
        const counter = await tx.workspace.updateMany({
          where: { id: workspaceId, storageReservedBytes: { gte: size } },
          data: { storageReservedBytes: { decrement: size }, storageUsedBytes: { increment: size } },
        });
        if (!counter.count) throw new Error('Workspace storage reservation was lost');
        const stored = await tx.storedFile.findUniqueOrThrow({
          where: { id: reservation.id },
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
        await tx.auditLog.create({
          data: { workspaceId, actorId: userId, action: 'FILE_UPLOADED', targetType: 'StoredFile', targetId: reservation.id,
            metadata: { folderId: folderId ?? null, fileName: originalName } satisfies Prisma.InputJsonValue },
        });
        return { ...stored, name: stored.originalName, sizeBytes: stored.sizeBytes.toString() };
      });
    } catch (error) {
      try {
        await this.objects.delete(reservation.objectKey);
        await this.prisma.$transaction(async (tx) => {
          const removed = await tx.storedFile.deleteMany({ where: { id: reservation.id, workspaceId } });
          if (removed.count) {
            await tx.workspace.updateMany({
              where: { id: workspaceId, storageReservedBytes: { gte: size } },
              data: { storageReservedBytes: { decrement: size } },
            });
          }
        });
      } catch {
        // Reservation remains billed until cleanup can safely recover the object.
      }
      if (error instanceof ConflictException || error instanceof NotFoundException || error instanceof PayloadTooLargeException) throw error;
      throw new ServiceUnavailableException('File storage is temporarily unavailable.');
    }
  }

  async uploadGenerated(workspaceId: string, userId: string, name: string, contents: Buffer, folderId?: string | null) {
    return this.upload(
      workspaceId,
      userId,
      { buffer: contents, size: contents.length, originalname: name, mimetype: 'application/pdf' } as UploadInput,
      folderId ?? undefined,
      undefined,
      true,
    );
  }

  async uploadScan(
    workspaceId: string,
    userId: string,
    file: UploadInput,
    folderId?: string,
    scanSourceFileId?: string,
  ) {
    const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    const subscription = await this.prisma.subscription.findUnique({
      where: { userId: member.workspace.ownerUserId },
    });
    if (!subscription) throw new NotFoundException('Subscription not found');
    const plan = await this.plans.currentPlan(subscription);
    await this.plans.requireFeature(plan, 'canScanDocuments');
    return this.upload(workspaceId, userId, file, folderId, 'canScanDocuments', false, false, scanSourceFileId);
  }

  async replaceContent(
    workspaceId: string,
    userId: string,
    fileId: string,
    replacement: UploadInput,
    changeSummary?: string,
    expectedEtag?: string,
  ) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    if (!isUploadInput(replacement)) {
      throw new BadRequestException('The uploaded file is invalid');
    }
    if (replacement.size < 1) throw new PayloadTooLargeException('Empty files are not supported');
    const current = await this.authorizedFile(workspaceId, userId, fileId, 'editFiles', true);
    assertFileIfMatch(expectedEtag);
    if (expectedEtag !== fileEtag(current.objectKey)) throwFilePreconditionFailed();
    assertSameFileExtension(current.originalName, replacement.originalname);
    const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    const uploaderSubscription = await this.prisma.subscription.findUnique({ where: { userId } });
    if (!uploaderSubscription) throw new NotFoundException('Subscription not found');
    const uploaderPlan = await this.plans.currentPlan(uploaderSubscription);
    assertPlanFileSize(uploaderPlan, replacement.size);
    const subscription = await this.prisma.subscription.findUnique({
      where: { userId: member.workspace.ownerUserId },
    });
    if (!subscription) throw new NotFoundException('Subscription not found');
    const plan = await this.plans.currentPlan(subscription);
    const isInitialWrite = current.initialContentDraft && current.userId === userId;
    if (!isInitialWrite) await this.plans.requireFeature(plan, 'canEditDocuments');
    await this.objects.assertConfigured();

    const nextKey = `${member.workspace.ownerUserId}/workspaces/${workspaceId}/${randomUUID()}`;
    const nextSize = BigInt(replacement.size);
    const contentType = (replacement.mimetype || 'application/octet-stream').slice(0, 255);
    const contentHash = await hashUploadInput(replacement);
    await this.objects.put(nextKey, replacement.buffer ?? replacement, contentType);
    let prunedVersions: Array<{ id: string; objectKey: string; sizeBytes: bigint }> = [];
    try {
      await this.prisma.$transaction(async (tx) => {
        const workspace = await tx.workspace.findUnique({ where: { id: workspaceId } });
        if (!workspace) throw new NotFoundException('Workspace not found');
        const subscription = await tx.subscription.findUnique({
          where: { userId: member.workspace.ownerUserId },
        });
        if (!subscription) throw new NotFoundException('Subscription not found');
        const plan = await this.plans.currentPlan(subscription, tx);
        const entitlements = await this.plans.getEntitlements(plan, tx);
        if (!isInitialWrite) await this.plans.requireFeature(plan, 'canEditDocuments', tx);
        const versions = await tx.storedFileVersion.findMany({
          where: { storedFileId: current.id },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, objectKey: true, sizeBytes: true },
        });
        prunedVersions = versions.slice(0, Math.max(0, versions.length + 1 - MAX_STORED_FILE_VERSIONS));
        const prunedBytes = prunedVersions.reduce((total, version) => total + version.sizeBytes, 0n);
        const delta = nextSize - prunedBytes;
        if (workspace.storageUsedBytes < (delta < 0n ? -delta : 0n)) {
          throw new ConflictException('Workspace storage accounting is inconsistent. Please contact support.');
        }
        if (
          delta > 0n
          && workspace.storageUsedBytes + workspace.storageReservedBytes + delta
            > entitlements.storageLimitBytes
        ) {
          throw new PayloadTooLargeException(getPlanLimitMessage(plan, 'storage'));
        }
        const adjusted = await tx.workspace.updateMany({
          where: {
            id: workspaceId,
            storageUsedBytes: workspace.storageUsedBytes,
            storageReservedBytes: workspace.storageReservedBytes,
          },
          data: { storageUsedBytes: { increment: delta } },
        });
        if (!adjusted.count) throw new ConflictException('Workspace storage is busy. Please retry saving.');
        const updated = await tx.storedFile.updateMany({
          where: {
            id: current.id, workspaceId, status: StoredFileStatus.READY,
            objectKey: current.objectKey,
            sizeBytes: current.sizeBytes,
            initialContentDraft: current.initialContentDraft,
          },
          data: {
            objectKey: nextKey,
            sizeBytes: nextSize,
            mimeType: contentType,
            contentHash,
            ocrText: null,
            initialContentDraft: false,
          },
        });
        if (!updated.count) throwFilePreconditionFailed();
        await tx.storedFileVersion.create({
          data: {
            storedFileId: current.id,
            objectKey: current.objectKey,
            mimeType: current.mimeType,
            sizeBytes: current.sizeBytes,
            contentHash: current.contentHash,
            createdByUserId: userId,
          },
        });
        if (prunedVersions.length) {
          await tx.storedFileVersion.deleteMany({
            where: { id: { in: prunedVersions.map((version) => version.id) }, storedFileId: current.id },
          });
        }
        await tx.auditLog.create({
          data: {
            workspaceId,
            actorId: userId,
            action: isInitialWrite ? 'FILE_INITIAL_CONTENT_SAVED' : 'FILE_EDITED',
            targetType: 'StoredFile',
            targetId: fileId,
            metadata: {
              fileName: current.originalName,
              changeSummary: changeSummary?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200)
                || 'Updated file contents',
            } satisfies Prisma.InputJsonValue,
          },
        });
      });
    } catch (error) {
      try {
        await this.objects.delete(nextKey);
      } catch {
        this.logger.error(`Could not remove replacement object for file ${fileId}`);
      }
      throw error;
    }
    for (const version of prunedVersions) {
      try {
        await this.objects.delete(version.objectKey);
      } catch {
        this.logger.error(`Could not remove expired workspace version object for file ${fileId}`);
      }
    }
    return {
      id: current.id,
      name: current.originalName,
      mimeType: contentType,
      sizeBytes: nextSize.toString(),
      etag: fileEtag(nextKey),
    };
  }

  async getZohoOfficeDocument(workspaceId: string, userId: string, fileId: string) {
    const file = await this.authorizedFile(workspaceId, userId, fileId, 'downloadFiles');
    if (file.encrypted || file.eventId) {
      throw new BadRequestException('This file cannot be opened in Zoho Office Integrator.');
    }
    const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    const isInitialWrite = file.initialContentDraft && file.userId === userId;
    let canEdit = member.role === WorkspaceRole.OWNER || member.role === WorkspaceRole.ADMIN || isInitialWrite;
    if (!canEdit && file.folderId) {
      try {
        await this.allowedFolder(workspaceId, userId, file.folderId, 'editFiles');
        canEdit = true;
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
      }
    }
    if (canEdit) await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    const subscription = await this.prisma.subscription.findUnique({
      where: { userId: member.workspace.ownerUserId },
    });
    if (!subscription) throw new NotFoundException('Subscription not found');
    const plan = await this.plans.currentPlan(subscription);
    if (canEdit) {
      const uploaderSubscription = await this.prisma.subscription.findUnique({ where: { userId } });
      if (!uploaderSubscription) throw new NotFoundException('Subscription not found');
      const uploaderPlan = await this.plans.currentPlan(uploaderSubscription);
      assertPlanFileSize(uploaderPlan, Number(file.sizeBytes));
      if (!isInitialWrite) await this.plans.requireFeature(plan, 'canEditDocuments');
    }
    return { ...file, canEdit };
  }

  async listVersions(workspaceId: string, userId: string, fileId: string) {
    await this.authorizedFile(workspaceId, userId, fileId, 'viewFiles');
    const versions = await this.prisma.storedFileVersion.findMany({
      where: { storedFileId: fileId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, mimeType: true, sizeBytes: true, createdAt: true },
    });
    return versions.map(({ sizeBytes, ...version }) => ({ ...version, sizeBytes: sizeBytes.toString() }));
  }

  async restoreVersion(workspaceId: string, userId: string, fileId: string, versionId: string) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    const current = await this.authorizedFile(workspaceId, userId, fileId, 'editFiles');
    const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    const subscription = await this.prisma.subscription.findUnique({
      where: { userId: member.workspace.ownerUserId },
    });
    if (!subscription) throw new NotFoundException('Subscription not found');
    const plan = await this.plans.currentPlan(subscription);
    await this.plans.requireFeature(plan, 'canEditDocuments');

    let restoredVersion: { mimeType: string; sizeBytes: bigint } | null = null;
    await this.prisma.$transaction(async (tx) => {
      const version = await tx.storedFileVersion.findFirst({
        where: { id: versionId, storedFileId: fileId },
      });
      if (!version) throw new NotFoundException('File version not found');
      const changed = await tx.storedFile.updateMany({
        where: {
          id: fileId,
          workspaceId,
          status: StoredFileStatus.READY,
          objectKey: current.objectKey,
          sizeBytes: current.sizeBytes,
        },
        data: {
          objectKey: version.objectKey,
          mimeType: version.mimeType,
          sizeBytes: version.sizeBytes,
          contentHash: version.contentHash,
          ocrText: null,
        },
      });
      if (!changed.count) throw new ConflictException('This file changed while restoring its version.');
      await tx.storedFileVersion.delete({ where: { id: version.id } });
      await tx.storedFileVersion.create({
        data: {
          storedFileId: fileId,
          objectKey: current.objectKey,
          mimeType: current.mimeType,
          sizeBytes: current.sizeBytes,
          contentHash: current.contentHash,
          createdByUserId: userId,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId,
          actorId: userId,
          action: 'FILE_VERSION_RESTORED',
          targetType: 'StoredFile',
          targetId: fileId,
          metadata: { versionId } satisfies Prisma.InputJsonValue,
        },
      });
      restoredVersion = version;
    });
    return {
      id: current.id,
      name: current.originalName,
      mimeType: restoredVersion!.mimeType,
      sizeBytes: restoredVersion!.sizeBytes.toString(),
    };
  }

  private async authorizedFile(
    workspaceId: string,
    userId: string,
    fileId: string,
    permission: string,
    allowUploaderInitialWrite = false,
  ) {
    const file = await this.prisma.storedFile.findFirst({
      where: { id: fileId, workspaceId, status: StoredFileStatus.READY },
      select: {
        id: true,
        userId: true,
        folderId: true,
        objectKey: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
        contentHash: true,
        initialContentDraft: true,
        encrypted: true,
        eventId: true,
      },
    });
    if (!file) throw new NotFoundException('File not found');
    const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
    const effectivePermission = allowUploaderInitialWrite
      && file.initialContentDraft
      && file.userId === userId
      ? 'uploadFiles'
      : permission;
    if (file.folderId) await this.allowedFolder(workspaceId, userId, file.folderId, effectivePermission);
    else if (member.role !== WorkspaceRole.OWNER && member.role !== WorkspaceRole.ADMIN) throw new NotFoundException('File not found');
    return file;
  }

  async download(workspaceId: string, userId: string, fileId: string) {
    const file = await this.authorizedFile(workspaceId, userId, fileId, 'downloadFiles');
    try {
      const object = await this.objects.get(file.objectKey);
      await this.audit(workspaceId, userId, 'FILE_DOWNLOADED', 'StoredFile', fileId);
      return { ...object, name: file.originalName, contentType: file.mimeType, etag: fileEtag(file.objectKey) };
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('File storage is temporarily unavailable.');
    }
  }

  async downloadZohoOfficeDocument(workspaceId: string, userId: string, fileId: string, expectedObjectKey: string) {
    const authorized = await this.authorizedFile(workspaceId, userId, fileId, 'downloadFiles');
    if (authorized.objectKey !== expectedObjectKey) {
      throw new ConflictException('The document changed. Reopen the latest version before editing.');
    }
    const file = await this.prisma.storedFile.findFirst({
      where: {
        id: fileId,
        workspaceId,
        objectKey: expectedObjectKey,
        status: StoredFileStatus.READY,
        deletedAt: null,
        eventId: null,
      },
      select: { originalName: true, mimeType: true, encrypted: true },
    });
    if (!file || file.encrypted) throw new NotFoundException('File not found');
    try {
      const object = await this.objects.get(expectedObjectKey);
      await this.audit(workspaceId, userId, 'FILE_DOWNLOADED', 'StoredFile', fileId);
      return { ...object, name: file.originalName, contentType: file.mimeType, etag: fileEtag(expectedObjectKey) };
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('File storage is temporarily unavailable.');
    }
  }

  async renameFile(workspaceId: string, userId: string, fileId: string, name: string) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    await this.authorizedFile(workspaceId, userId, fileId, 'renameFiles');
    const updated = await this.prisma.storedFile.updateMany({
      where: { id: fileId, workspaceId, status: StoredFileStatus.READY },
      data: { originalName: this.name(name) },
    });
    if (!updated.count) throw new NotFoundException('File not found');
    await this.audit(workspaceId, userId, 'FILE_RENAMED', 'StoredFile', fileId);
    return this.prisma.storedFile.findFirst({
      where: { id: fileId, workspaceId },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, folderId: true, createdAt: true },
    });
  }

  async moveFile(workspaceId: string, userId: string, fileId: string, destinationFolderId?: string) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    const file = await this.authorizedFile(workspaceId, userId, fileId, 'moveFiles');
    if (destinationFolderId) await this.allowedFolder(workspaceId, userId, destinationFolderId, 'uploadFiles');
    else {
      const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
      if (member.role !== WorkspaceRole.OWNER && member.role !== WorkspaceRole.ADMIN) throw new NotFoundException('Folder not found');
    }
    const updated = await this.prisma.storedFile.updateMany({
      where: { id: fileId, workspaceId, status: StoredFileStatus.READY },
      data: { folderId: destinationFolderId ?? null },
    });
    if (!updated.count) throw new NotFoundException('File not found');
    await this.audit(workspaceId, userId, 'FILE_MOVED', 'StoredFile', fileId, { from: file.folderId, to: destinationFolderId ?? null });
    return { id: fileId, folderId: destinationFolderId ?? null };
  }

  async deleteFile(workspaceId: string, userId: string, fileId: string) {
    await this.workspaceSubscriptions.requireWriteAccess(workspaceId);
    const file = await this.prisma.storedFile.findFirst({
      where: { id: fileId, workspaceId, status: { in: [StoredFileStatus.READY, StoredFileStatus.DELETING] } },
      select: {
        id: true,
        userId: true,
        folderId: true,
        objectKey: true,
        originalName: true,
        sizeBytes: true,
        status: true,
      },
    });
    if (!file) throw new NotFoundException('File not found');
    if (file.status === StoredFileStatus.READY) {
      await this.authorizedFile(workspaceId, userId, fileId, 'deleteFiles');
      const claimed = await this.prisma.storedFile.updateMany({
        where: { id: file.id, workspaceId, status: StoredFileStatus.READY },
        data: { status: StoredFileStatus.DELETING },
      });
      if (!claimed.count) throw new ConflictException('File deletion is already in progress');
    } else {
      const member = await this.workspaces.authorizeWorkspace(workspaceId, userId);
      if (file.folderId) await this.allowedFolder(workspaceId, userId, file.folderId, 'deleteFiles');
      else if (member.role !== WorkspaceRole.OWNER && member.role !== WorkspaceRole.ADMIN) {
        throw new NotFoundException('File not found');
      }
    }
    const versions = await this.prisma.storedFileVersion.findMany({
      where: { storedFileId: file.id },
      select: { objectKey: true, sizeBytes: true },
    });
    try {
      for (const version of versions) await this.objects.delete(version.objectKey);
      await this.objects.delete(file.objectKey);
    } catch {
      // Keep the row in DELETING so a retry can finish idempotent object cleanup.
      throw new ServiceUnavailableException('File storage is temporarily unavailable.');
    }
    try {
      await this.prisma.$transaction(async (tx) => {
        const deleting = await tx.storedFile.findFirst({ where: { id: file.id, workspaceId, status: StoredFileStatus.DELETING } });
        if (!deleting) return;
        const totalBytes = deleting.sizeBytes + versions.reduce((total, version) => total + version.sizeBytes, 0n);
        const counterField = deleting.quotaReserved ? 'storageReservedBytes' : 'storageUsedBytes';
        const decremented = await tx.workspace.updateMany({
          where: { id: workspaceId, [counterField]: { gte: totalBytes } },
          data: { [counterField]: { decrement: totalBytes } },
        });
        if (!decremented.count) throw new Error('Workspace quota counter is inconsistent');
        await tx.storedFile.delete({ where: { id: file.id } });
        await tx.auditLog.create({ data: { workspaceId, actorId: userId, action: 'FILE_DELETED', targetType: 'StoredFile', targetId: fileId } });
      });
    } catch {
      throw new ServiceUnavailableException('File deletion is pending; please retry shortly.');
    }
  }

  private async audit(workspaceId: string, actorId: string, action: string, targetType: string, targetId: string, metadata?: Prisma.InputJsonValue) {
    await this.prisma.auditLog.create({
      data: { workspaceId, actorId, action, targetType, targetId, ...(metadata ? { metadata } : {}) },
    });
  }
}
