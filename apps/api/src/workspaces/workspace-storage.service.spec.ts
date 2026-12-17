jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {
    constructor(message?: string, readonly status?: number) {
      super(message);
    }
  }
  return {
    Injectable: () => (target: unknown) => target,
    HttpException: MockHttpException,
    HttpStatus: { PRECONDITION_REQUIRED: 428, PRECONDITION_FAILED: 412 },
    Logger: class { error() {} },
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    NotFoundException: MockHttpException,
    PayloadTooLargeException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
  };
});

import { NotFoundException } from '@nestjs/common';
import { StoredFileStatus, WorkspaceRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { fileEtag } from '../storage/file-etag';
import { WorkspacesService } from './workspaces.service';
import { WorkspaceStorageService } from './workspace-storage.service';

describe('workspace storage authorization', () => {
  const folderFindMany = jest.fn();
  const folderCreate = jest.fn();
  const memberFindMany = jest.fn();
  const permissionCreateMany = jest.fn();
  const notificationCreateMany = jest.fn();
  const auditLogCreate = jest.fn();
  const fileFindMany = jest.fn();
  const fileFindFirst = jest.fn();
  const getObject = jest.fn();
  const authorizeWorkspace = jest.fn();
  const authorizeFolder = jest.fn();
  const folderAccessSnapshot = jest.fn();
  const transaction = jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
    folder: { create: folderCreate },
    workspaceMember: { findMany: memberFindMany },
    folderPermission: { createMany: permissionCreateMany },
    notification: { createMany: notificationCreateMany },
    auditLog: { create: auditLogCreate },
    storedFileVersion: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  }));

  const service = new WorkspaceStorageService(
    {
      folder: { findMany: folderFindMany, create: folderCreate },
      storedFile: { findMany: fileFindMany, findFirst: fileFindFirst },
      auditLog: { create: auditLogCreate },
      $transaction: transaction,
    } as unknown as PrismaService,
    { get: getObject } as unknown as ObjectStorageService,
    { authorizeWorkspace, authorizeFolder, folderAccessSnapshot } as unknown as WorkspacesService,
    {} as never,
    { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('workspace scan source references', () => {
    const createReservationHarness = (source: { id: string } | null) => {
      const sourceFindFirst = jest.fn().mockResolvedValue(source);
      const storedFileCreate = jest.fn().mockResolvedValue({ id: 'artifact-id' });
      const workspaceUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
      const tx = {
        folder: { findFirst: jest.fn() },
        storedFile: { findFirst: sourceFindFirst, create: storedFileCreate },
        workspace: {
          findUnique: jest.fn().mockResolvedValue({ id: 'workspace-a', storageUsedBytes: 0n, storageReservedBytes: 0n }),
          updateMany: workspaceUpdateMany,
        },
        subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'FREE' }) },
      };
      const service = new WorkspaceStorageService(
        {
          $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
        } as unknown as PrismaService,
        {} as ObjectStorageService,
        {} as WorkspacesService,
        {
          currentPlan: jest.fn().mockResolvedValue('FREE'),
          getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 100n }),
          requireFeature: jest.fn().mockResolvedValue(undefined),
        } as never,
        {} as never,
      );
      return { service, sourceFindFirst, storedFileCreate, workspaceUpdateMany };
    };

    it('links an active source from the same workspace to the new artifact', async () => {
      const harness = createReservationHarness({ id: 'source-scan-id' });

      await (harness.service as any).reserve(
        'workspace-a', 'uploader-a', 'owner-a', undefined, 12n, undefined, false, 'source-scan-id',
      );

      expect(harness.sourceFindFirst).toHaveBeenCalledWith({
        where: {
          id: 'source-scan-id',
          workspaceId: 'workspace-a',
          status: StoredFileStatus.READY,
          deletedAt: null,
        },
        select: { id: true },
      });
      expect(harness.storedFileCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ scanSourceFileId: 'source-scan-id' }),
      }));
    });

    it('rejects a workspace source that is missing, inactive, or belongs to another workspace', async () => {
      const harness = createReservationHarness(null);

      await expect((harness.service as any).reserve(
        'workspace-a', 'uploader-a', 'owner-a', undefined, 12n, undefined, false, 'source-scan-id',
      )).rejects.toThrow('Source scan file not found');

      expect(harness.workspaceUpdateMany).not.toHaveBeenCalled();
      expect(harness.storedFileCreate).not.toHaveBeenCalled();
    });
  });

  const snapshot = (
    role: WorkspaceRole,
    folders: Array<{ id: string; name?: string; parentFolderId?: string | null; createdAt?: Date }> = [],
    access: Record<string, string[]> = {},
  ) => ({
    member: { role },
    folders,
    accessibleFolderIds: new Map(Object.entries(access).map(([key, ids]) => [key, new Set(ids)])),
  });

  it('omits inaccessible folders from a workspace listing', async () => {
    folderAccessSnapshot.mockResolvedValue(snapshot(WorkspaceRole.STAFF, [
      { id: 'secret-folder', name: 'Payroll', parentFolderId: null },
    ], { viewFolder: [], viewFiles: [] }));

    await expect(service.list('workspace-a', 'staff-a')).resolves.toEqual({
      workspaceId: 'workspace-a',
      folderId: null,
      folders: [],
      files: [],
    });

    expect(fileFindMany).not.toHaveBeenCalled();
  });

  it('requires a current ETag before replacing workspace file content', async () => {
    fileFindFirst.mockResolvedValue({
      id: 'workspace-file',
      userId: 'owner-a',
      folderId: null,
      objectKey: 'workspaces/workspace-a/opaque-object',
      originalName: 'report.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 12n,
      contentHash: null,
      initialContentDraft: false,
      encrypted: false,
      eventId: null,
    });
    authorizeWorkspace.mockResolvedValue({ role: WorkspaceRole.OWNER });

    await expect(service.replaceContent(
      'workspace-a',
      'owner-a',
      'workspace-file',
      {
        buffer: Buffer.from('new contents'),
        size: 12,
        originalname: 'report.docx',
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
    )).rejects.toMatchObject({ status: 428 });

    await expect(service.replaceContent(
      'workspace-a',
      'owner-a',
      'workspace-file',
      {
        buffer: Buffer.from('new contents'),
        size: 12,
        originalname: 'report.docx',
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
      undefined,
      fileEtag('workspaces/workspace-a/stale-object'),
    )).rejects.toMatchObject({ status: 412 });
  });

  it('batches version reads for claimed stale workspace files', async () => {
    const staleFiles = [
      { id: 'stale-1', objectKey: 'workspace/stale-1', status: StoredFileStatus.UPLOADING },
      { id: 'stale-2', objectKey: 'workspace/stale-2', status: StoredFileStatus.DELETING },
    ];
    const versions = jest.fn().mockResolvedValue([
      { storedFileId: 'stale-1', objectKey: 'workspace/stale-1-version', sizeBytes: 3n },
      { storedFileId: 'stale-2', objectKey: 'workspace/stale-2-version', sizeBytes: 4n },
    ]);
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const txFileFindFirst = jest.fn().mockResolvedValue({
      id: 'stale-file',
      sizeBytes: 10n,
      quotaReserved: false,
    });
    const txWorkspaceUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const txFileDelete = jest.fn();
    const cleanupService = new WorkspaceStorageService({
      storedFile: {
        findMany: jest.fn().mockResolvedValue(staleFiles),
        updateMany,
      },
      storedFileVersion: { findMany: versions },
      $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        storedFile: { findFirst: txFileFindFirst, delete: txFileDelete },
        workspace: { updateMany: txWorkspaceUpdateMany },
      })),
    } as unknown as PrismaService, {
      delete: jest.fn().mockResolvedValue(undefined),
    } as unknown as ObjectStorageService, {} as WorkspacesService, {} as never, {} as never);

    await (cleanupService as any).cleanExpiredReservations('workspace-id');

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(versions).toHaveBeenCalledTimes(1);
    expect(versions).toHaveBeenCalledWith({
      where: { storedFileId: { in: ['stale-1', 'stale-2'] } },
      select: { storedFileId: true, objectKey: true, sizeBytes: true },
    });
  });

  it('lists unindexed files only from folders where the member can download files', async () => {
    folderAccessSnapshot.mockResolvedValue(snapshot(WorkspaceRole.STAFF, [], {
      downloadFiles: ['download-folder'],
    }));
    fileFindMany.mockResolvedValue([{
      id: 'visible-file',
      originalName: 'scan.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 120n,
    }]);
    const storage = new WorkspaceStorageService(
      { folder: { findMany: folderFindMany }, storedFile: { findMany: fileFindMany } } as unknown as PrismaService,
      {} as ObjectStorageService,
      { folderAccessSnapshot } as unknown as WorkspacesService,
      {} as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(storage.listUnindexed('workspace-a', 'staff-a')).resolves.toEqual([{
      id: 'visible-file',
      name: 'scan.pdf',
      mimeType: 'application/pdf',
      sizeBytes: '120',
    }]);
    expect(fileFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: 'workspace-a',
        status: 'READY',
        deletedAt: null,
        ocrText: null,
        folderId: { in: ['download-folder'] },
      }),
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
    }));
    expect(folderAccessSnapshot).toHaveBeenCalledWith('workspace-a', 'staff-a', ['downloadFiles']);
  });

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'returns the latest ready recent files, including root files, for a %s',
    async (role) => {
      const createdAt = new Date('2026-11-30T12:00:00.000Z');
      folderAccessSnapshot.mockResolvedValue(snapshot(role));
      fileFindMany.mockResolvedValue([{
        id: 'recent-file',
        originalName: 'minutes.pdf',
        sizeBytes: 240n,
        createdAt,
        folderId: null,
        mimeType: 'application/pdf',
      }]);

      await expect(service.recentFiles('workspace-a', 'admin-a')).resolves.toEqual({
        workspaceId: 'workspace-a',
        files: [{
          id: 'recent-file',
          name: 'minutes.pdf',
          sizeBytes: '240',
          createdAt,
          folderId: null,
          mimeType: 'application/pdf',
        }],
      });
      expect(fileFindMany).toHaveBeenCalledWith({
        where: {
          workspaceId: 'workspace-a',
          status: 'READY',
          deletedAt: null,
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
    },
  );

  it('limits members recent files to folders where they have viewFiles permission', async () => {
    const newest = new Date('2026-11-30T12:00:00.000Z');
    folderAccessSnapshot.mockResolvedValue(snapshot(WorkspaceRole.STAFF, [], {
      viewFiles: ['visible-folder'],
    }));
    fileFindMany.mockResolvedValue([{
      id: 'visible-file',
      originalName: 'visible.pdf',
      sizeBytes: 120n,
      createdAt: newest,
      folderId: 'visible-folder',
      mimeType: 'application/pdf',
    }]);

    await expect(service.recentFiles('workspace-a', 'staff-a')).resolves.toEqual({
      workspaceId: 'workspace-a',
      files: [{
        id: 'visible-file',
        name: 'visible.pdf',
        sizeBytes: '120',
        createdAt: newest,
        folderId: 'visible-folder',
        mimeType: 'application/pdf',
      }],
    });
    expect(fileFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        workspaceId: 'workspace-a',
        status: 'READY',
        deletedAt: null,
        folderId: { in: ['visible-folder'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    }));
    expect(folderAccessSnapshot).toHaveBeenCalledWith('workspace-a', 'staff-a', ['viewFiles']);
  });

  it('searches visible workspace files by OCR content without returning OCR text', async () => {
    folderAccessSnapshot.mockResolvedValue(snapshot(WorkspaceRole.STAFF, [], {
      viewFiles: ['visible-folder'],
      downloadFiles: [],
    }));
    const createdAt = new Date();
    fileFindMany.mockResolvedValue([{
      id: 'content-match',
      originalName: 'scan.pdf',
      ocrText: 'Confidential invoice reference',
      mimeType: 'application/pdf',
      sizeBytes: 120n,
      folderId: 'visible-folder',
      createdAt,
      isFavorite: false,
    }]);
    const storage = new WorkspaceStorageService(
      { folder: { findMany: folderFindMany }, storedFile: { findMany: fileFindMany } } as unknown as PrismaService,
      {} as ObjectStorageService,
      { folderAccessSnapshot } as unknown as WorkspacesService,
      {} as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    const result = await storage.search('workspace-a', 'staff-a', 'invoice');

    expect(result).toEqual({
      workspaceId: 'workspace-a',
      files: [{
        id: 'content-match',
        name: 'scan.pdf',
        mimeType: 'application/pdf',
        sizeBytes: '120',
        folderId: 'visible-folder',
        createdAt,
        isFavorite: false,
        canDownload: false,
        matchedBy: 'content',
      }],
    });
    expect(JSON.stringify(result)).not.toContain('Confidential');
    expect(fileFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        workspaceId: 'workspace-a',
        folderId: { in: ['visible-folder'] },
        OR: [
          { originalName: { contains: 'invoice', mode: 'insensitive' } },
          { ocrText: { contains: 'invoice', mode: 'insensitive' } },
        ],
      }),
      take: 50,
    }));
    expect(folderAccessSnapshot).toHaveBeenCalledWith(
      'workspace-a',
      'staff-a',
      ['viewFiles', 'downloadFiles'],
    );
  });

  it('allows OCR updates for members with view access to the file', async () => {
    const findFirst = jest.fn().mockResolvedValue({
      id: 'file-a',
      folderId: 'visible-folder',
      userId: 'uploader-a',
      objectKey: 'key',
      originalName: 'scan.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 120n,
    });
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    authorizeWorkspace.mockResolvedValue({ role: WorkspaceRole.STAFF });
    authorizeFolder.mockResolvedValue({});
    const storage = new WorkspaceStorageService(
      { storedFile: { findFirst, updateMany } } as unknown as PrismaService,
      {} as ObjectStorageService,
      { authorizeWorkspace, authorizeFolder } as unknown as WorkspacesService,
      {} as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(storage.setOcrText('workspace-a', 'staff-a', 'file-a', 'invoice terms'))
      .resolves.toEqual({ id: 'file-a', characterCount: 13 });
    expect(authorizeFolder).toHaveBeenCalledWith('workspace-a', 'staff-a', 'visible-folder', 'viewFiles');
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'file-a',
        workspaceId: 'workspace-a',
        folderId: 'visible-folder',
        status: 'READY',
      },
      data: { ocrText: 'invoice terms' },
    });
  });

  it('denies non-admin access to OCR updates for root files', async () => {
    const findFirst = jest.fn().mockResolvedValue({
      id: 'root-file',
      folderId: null,
      userId: 'uploader-a',
      objectKey: 'key',
      originalName: 'private.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 120n,
    });
    const updateMany = jest.fn();
    authorizeWorkspace.mockResolvedValue({ role: WorkspaceRole.STAFF });
    const storage = new WorkspaceStorageService(
      { storedFile: { findFirst, updateMany } } as unknown as PrismaService,
      {} as ObjectStorageService,
      { authorizeWorkspace, authorizeFolder } as unknown as WorkspacesService,
      {} as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(storage.setOcrText('workspace-a', 'staff-a', 'root-file', 'private text'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('includes root-level files only for workspace administrators in search', async () => {
    folderAccessSnapshot.mockResolvedValue(snapshot(WorkspaceRole.ADMIN));
    fileFindMany.mockResolvedValue([{
      id: 'root-file',
      originalName: 'records.pdf',
      ocrText: null,
      mimeType: 'application/pdf',
      sizeBytes: 120n,
      folderId: null,
      createdAt: new Date(),
      isFavorite: false,
    }]);

    const result = await service.search('workspace-a', 'admin-a', 'records');
    expect(result).toMatchObject({
      workspaceId: 'workspace-a',
      files: [{ id: 'root-file', canDownload: true, matchedBy: 'name' }],
    });
    expect(fileFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.not.objectContaining({ folderId: expect.anything() }),
      take: 50,
    }));
  });

  it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
    'allows a %s to create a root shared folder',
    async (role) => {
      authorizeWorkspace.mockResolvedValue({ role });
      folderCreate.mockResolvedValue({
        id: 'folder-a', name: 'Operations', parentFolderId: null, createdAt: new Date(),
      });

      await expect(service.createFolder('workspace-a', 'creator-a', 'Operations'))
        .resolves.toMatchObject({ id: 'folder-a', name: 'Operations' });
      expect(folderCreate).toHaveBeenCalledWith(expect.objectContaining({
        data: { workspaceId: 'workspace-a', userId: 'creator-a', name: 'Operations', parentFolderId: null },
      }));
    },
  );

  it('creates a shared folder with view-and-upload access for selected active staff', async () => {
    authorizeWorkspace.mockResolvedValue({ role: WorkspaceRole.OWNER });
    folderCreate.mockResolvedValue({
      id: 'folder-a', name: 'Operations', parentFolderId: null, createdAt: new Date(),
    });
    memberFindMany.mockResolvedValue([{ id: 'member-staff', userId: 'staff-a' }]);

    await expect(service.createFolder('workspace-a', 'owner-a', 'Operations', undefined, ['member-staff']))
      .resolves.toMatchObject({ id: 'folder-a', name: 'Operations' });

    expect(permissionCreateMany).toHaveBeenCalledWith({
      data: [{
        workspaceId: 'workspace-a',
        folderId: 'folder-a',
        memberId: 'member-staff',
        effect: 'GRANT',
        permissionKeys: ['viewFolder', 'viewFiles', 'downloadFiles', 'uploadFiles', 'createSubfolders'],
        inherit: true,
        createdById: 'owner-a',
        updatedById: 'owner-a',
      }],
    });
    expect(notificationCreateMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        workspaceId: 'workspace-a',
        userId: 'staff-a',
        type: 'FOLDER_ACCESS_GRANTED',
      })],
    });
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects attempts to assign inactive or non-staff workspace members', async () => {
    authorizeWorkspace.mockResolvedValue({ role: WorkspaceRole.OWNER });
    folderCreate.mockResolvedValue({
      id: 'folder-a', name: 'Operations', parentFolderId: null, createdAt: new Date(),
    });
    memberFindMany.mockResolvedValue([]);

    await expect(service.createFolder('workspace-a', 'owner-a', 'Operations', undefined, ['member-admin']))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(permissionCreateMany).not.toHaveBeenCalled();
  });

  it('records the edited document and changed locations in workspace activity', async () => {
    const auditCreate = jest.fn().mockResolvedValue({ id: 'audit-id' });
    const file = {
      id: 'file-a',
      userId: 'owner-a',
      folderId: null,
      objectKey: 'old-key',
      originalName: 'Plan.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 4n,
    };
    const tx = {
      workspace: {
        findUnique: jest.fn().mockResolvedValue({ storageUsedBytes: 4n, storageReservedBytes: 0n }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'BUSINESS' }) },
      storedFile: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      storedFileVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      auditLog: { create: auditCreate },
    };
    const prisma = {
      storedFile: { findFirst: jest.fn().mockResolvedValue(file) },
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'BUSINESS' }) },
      $transaction: jest.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
    };
    const objects = {
      assertConfigured: jest.fn().mockResolvedValue(undefined),
      put: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const workspaces = {
      authorizeWorkspace: jest.fn().mockResolvedValue({
        role: WorkspaceRole.OWNER,
        workspace: { ownerUserId: 'owner-a' },
      }),
      authorizeFolder,
    };
    const plans = {
      currentPlan: jest.fn().mockResolvedValue('BUSINESS'),
      getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 1024n }),
      requireFeature: jest.fn().mockResolvedValue(undefined),
    };
    const storage = new WorkspaceStorageService(
      prisma as unknown as PrismaService,
      objects as unknown as ObjectStorageService,
      workspaces as unknown as WorkspacesService,
      plans as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(storage.replaceContent(
      'workspace-a',
      'owner-a',
      'file-a',
      { buffer: Buffer.from('edit'), size: 4, originalname: 'Plan.xlsx', mimetype: file.mimeType },
      'Edited 2 spreadsheet cells: Sheet1!A1, Sheet1!B2',
      fileEtag(file.objectKey),
    )).resolves.toMatchObject({ id: 'file-a', name: 'Plan.xlsx' });

    expect(tx.storedFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ ocrText: null }),
    }));
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'FILE_EDITED',
        targetId: 'file-a',
        metadata: {
          fileName: 'Plan.xlsx',
          changeSummary: 'Edited 2 spreadsheet cells: Sheet1!A1, Sheet1!B2',
        },
      }),
    });
  });

  it('retains and quota-bills workspace document revisions with the ten-version limit', async () => {
      const file = {
        id: 'file-a',
        userId: 'owner-a',
        folderId: null,
        workspaceId: 'workspace-a',
        eventId: null,
        objectKey: 'workspace/old-key',
        originalName: 'Plan.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sizeBytes: 4n,
        contentHash: 'a'.repeat(64),
        initialContentDraft: false,
        encrypted: false,
      };
      const versions = Array.from({ length: 10 }, (_, index) => ({
        id: `version-${index}`,
        objectKey: `workspace/version-${index}`,
        sizeBytes: 2n,
        createdAt: new Date(index),
      }));
      const versionFindMany = jest.fn().mockResolvedValue(versions);
      const versionCreate = jest.fn().mockResolvedValue({});
      const versionDeleteMany = jest.fn().mockResolvedValue({ count: 1 });
      const workspaceUpdate = jest.fn().mockResolvedValue({ count: 1 });
      const tx = {
        workspace: {
          findUnique: jest.fn().mockResolvedValue({ storageUsedBytes: 20n, storageReservedBytes: 0n }),
          updateMany: workspaceUpdate,
        },
        subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'BUSINESS' }) },
        storedFile: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        storedFileVersion: {
          findMany: versionFindMany,
          create: versionCreate,
          deleteMany: versionDeleteMany,
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      };
      const prisma = {
        storedFile: { findFirst: jest.fn().mockResolvedValue(file) },
        subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'BUSINESS' }) },
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
      };
      const objects = {
        assertConfigured: jest.fn().mockResolvedValue(undefined),
        put: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue(undefined),
      };
      const plans = {
        currentPlan: jest.fn().mockResolvedValue('BUSINESS'),
        getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 1024n }),
        requireFeature: jest.fn().mockResolvedValue(undefined),
      };
      const storage = new WorkspaceStorageService(
        prisma as unknown as PrismaService,
        objects as unknown as ObjectStorageService,
        {
          authorizeWorkspace: jest.fn().mockResolvedValue({
            role: WorkspaceRole.OWNER,
            workspace: { ownerUserId: 'owner-a' },
          }),
          authorizeFolder,
        } as unknown as WorkspacesService,
        plans as never,
        { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
      );

      await storage.replaceContent('workspace-a', 'owner-a', 'file-a', {
        buffer: Buffer.from('new spreadsheet'),
        size: 15,
        originalname: 'Plan.xlsx',
        mimetype: file.mimeType,
      }, undefined, fileEtag(file.objectKey));

      expect(versionCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ objectKey: file.objectKey, sizeBytes: 4n }),
      });
      expect(versionDeleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['version-0'] }, storedFileId: 'file-a' },
      });
      expect(workspaceUpdate).toHaveBeenCalledWith(expect.objectContaining({
        data: { storageUsedBytes: { increment: 13n } },
      }));
      expect(objects.delete).toHaveBeenCalledWith('workspace/version-0');
      expect(objects.delete).not.toHaveBeenCalledWith(file.objectKey);
  });

  it('allows only the uploader to save initial workspace document content once', async () => {
    const file = {
      id: 'file-a',
      userId: 'staff-a',
      folderId: 'folder-a',
      objectKey: 'old-key',
      originalName: 'Plan.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 4n,
      initialContentDraft: true,
    };
    const fileFindFirst = jest.fn()
      .mockResolvedValueOnce(file)
      .mockResolvedValueOnce({ ...file, initialContentDraft: false });
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const auditCreate = jest.fn().mockResolvedValue({ id: 'audit-id' });
    const transactionClient = {
      workspace: {
        findUnique: jest.fn().mockResolvedValue({ storageUsedBytes: 4n, storageReservedBytes: 0n }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'FREE' }) },
      storedFile: { updateMany },
      storedFileVersion: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      auditLog: { create: auditCreate },
    };
    const plans = {
      currentPlan: jest.fn().mockResolvedValue('FREE'),
      getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 1024n }),
      requireFeature: jest.fn().mockRejectedValue(new Error('Document editing is not included')),
    };
    const authorizeWorkspace = jest.fn().mockResolvedValue({
      role: WorkspaceRole.STAFF,
      workspace: { ownerUserId: 'owner-a' },
    });
    const authorizeFolder = jest.fn().mockResolvedValue({});
    const storage = new WorkspaceStorageService(
      {
        storedFile: { findFirst: fileFindFirst },
        subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'FREE' }) },
        $transaction: jest.fn(async (callback: (tx: typeof transactionClient) => unknown) => callback(transactionClient)),
      } as unknown as PrismaService,
      {
        assertConfigured: jest.fn().mockResolvedValue(undefined),
        put: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue(undefined),
      } as unknown as ObjectStorageService,
      { authorizeWorkspace, authorizeFolder } as unknown as WorkspacesService,
      plans as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await storage.replaceContent(
      'workspace-a',
      'staff-a',
      'file-a',
      {
        buffer: Buffer.from('initial'),
        size: 7,
        originalname: 'Plan.xlsx',
        mimetype: file.mimeType,
      },
      undefined,
      fileEtag(file.objectKey),
    );

    expect(authorizeFolder).toHaveBeenCalledWith('workspace-a', 'staff-a', 'folder-a', 'uploadFiles');
    expect(plans.requireFeature).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ initialContentDraft: true }),
      data: expect.objectContaining({ initialContentDraft: false }),
    }));
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'FILE_INITIAL_CONTENT_SAVED' }),
    }));

    fileFindFirst.mockReset().mockResolvedValueOnce(file);
    await expect(storage.replaceContent(
      'workspace-a',
      'staff-b',
      'file-a',
      {
        buffer: Buffer.from('not the uploader'),
        size: 16,
        originalname: 'Plan.xlsx',
        mimetype: file.mimeType,
      },
      undefined,
      fileEtag(file.objectKey),
    )).rejects.toThrow('Document editing is not included');

    fileFindFirst.mockResolvedValueOnce({ ...file, initialContentDraft: false });
    await expect(storage.replaceContent(
      'workspace-a',
      'staff-a',
      'file-a',
      {
        buffer: Buffer.from('later edit'),
        size: 10,
        originalname: 'Plan.xlsx',
        mimetype: file.mimeType,
      },
      undefined,
      fileEtag(file.objectKey),
    )).rejects.toThrow('Document editing is not included');
  });

  it('shows an assigned subfolder at the top level when its parent is inaccessible', async () => {
    folderAccessSnapshot.mockResolvedValue(snapshot(WorkspaceRole.STAFF, [
      { id: 'private-parent', name: 'Private', parentFolderId: null },
      { id: 'shared-child', name: 'Shared with me', parentFolderId: 'private-parent' },
    ], { viewFolder: ['shared-child'], viewFiles: [] }));
    fileFindMany.mockResolvedValue([]);

    await expect(service.list('workspace-a', 'staff-a')).resolves.toEqual({
      workspaceId: 'workspace-a',
      folderId: null,
      folders: [{ id: 'shared-child', name: 'Shared with me', parentFolderId: null }],
      files: [],
    });
    expect(folderAccessSnapshot).toHaveBeenCalledWith(
      'workspace-a',
      'staff-a',
      ['viewFolder', 'viewFiles'],
      true,
      undefined,
    );
  });

  it('checks download permission before reading an object', async () => {
    fileFindFirst.mockResolvedValue({
      id: 'file-a',
      userId: 'uploader-a',
      folderId: 'folder-a',
      objectKey: 'workspace/file-a',
      originalName: 'payroll.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 10n,
    });
    authorizeWorkspace.mockResolvedValue({ role: WorkspaceRole.STAFF });
    authorizeFolder.mockRejectedValue(new NotFoundException());

    await expect(service.download('workspace-a', 'staff-a', 'file-a'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(authorizeFolder).toHaveBeenCalledWith('workspace-a', 'staff-a', 'folder-a', 'downloadFiles');
    expect(getObject).not.toHaveBeenCalled();
  });

  it('does not turn non-authorization failures into empty folder results', async () => {
    folderAccessSnapshot.mockRejectedValue(new Error('database unavailable'));

    await expect(service.list('workspace-a', 'staff-a')).rejects.toThrow('database unavailable');
  });
});
