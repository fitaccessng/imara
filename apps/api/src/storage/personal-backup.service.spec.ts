jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    Logger: class {
      warn() {}
      error() {}
    },
    NotFoundException: MockHttpException,
    PayloadTooLargeException: MockHttpException,
  };
});

import { BadRequestException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { PersonalBackupItemStatus, PersonalBackupStatus } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { PersonalBackupService } from './personal-backup.service';
import { PersonalBackupSelectionQueryDto, UpdatePersonalBackupSettingsDto } from './personal-backup.dto';

describe('PersonalBackupService', () => {
  const userId = 'c2f45610-1330-487e-95b3-49b90921fef4';
  const backupId = '900096c6-81b2-4c7f-9f4f-6251084d3e0b';
  const itemId = 'cab3d3f0-8427-4e8d-81ab-62680e88ec53';
  const bytes = Buffer.from('snapshot-independent-from-source');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const settings = {
    mode: 'manual',
    frequency: 'weekly',
    includeFileTypes: [],
    includeFolderIds: [],
    includeFileIds: [],
    retentionDays: 30,
    notificationsEnabled: true,
    nextBackupAt: null,
  };

  function makeService() {
    const storedFile = {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    };
    const session = {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ userId }),
      findFirst: jest.fn().mockResolvedValue({ userId, reservedBytes: 0n }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockResolvedValue({ _sum: { sizeBytes: 0n } }),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue(settings),
      create: jest.fn().mockResolvedValue({
        id: backupId,
        status: PersonalBackupStatus.QUEUED,
        createdAt: new Date(),
        completedAt: null,
        fileCount: 0,
        sizeBytes: 0n,
        error: null,
      }),
    };
    const item = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
    const tx = {
      personalBackupSession: session,
      personalBackupItem: item,
      subscription: {
        findUnique: jest.fn().mockResolvedValue({
          userId,
          plan: 'FREE',
          storageUsedBytes: 0n,
          storageReservedBytes: 0n,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      personalBackupSettings: {
        findUnique: jest.fn().mockResolvedValue({ notificationsEnabled: true }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      notification: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      storedFile,
      personalBackupSession: session,
      personalBackupItem: item,
      personalBackupSettings: {
        upsert: jest.fn().mockResolvedValue(settings),
        update: jest.fn().mockResolvedValue(settings),
        findUnique: jest.fn().mockResolvedValue({ notificationsEnabled: true }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      notification: {
        upsert: jest.fn().mockResolvedValue({}),
      },
      personalBackupRestoreReservation: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }: { data: { name: string } }) => ({ id: 'reservation-id', name: data.name })),
      },
      folder: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
      subscription: { findUnique: jest.fn() },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    };
    const objectMap = new Map<string, Buffer>();
    const objects = {
      get: jest.fn(async (key: string) => ({
        body: Readable.from([key === 'source-key' ? bytes : objectMap.get(key) ?? Buffer.alloc(0)]),
      })),
      putAndHash: jest.fn(async (key: string, input: { path: string }) => {
        const content = await readFile(input.path);
        objectMap.set(key, content);
        return createHash('sha256').update(content).digest('hex');
      }),
      delete: jest.fn(async (key: string) => { objectMap.delete(key); }),
    };
    const plans = {
      currentPlan: jest.fn().mockResolvedValue('FREE'),
      getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 100n }),
    };
    const storage = { upload: jest.fn() };
    return {
      service: new PersonalBackupService(prisma as never, objects as never, plans as never, storage as never),
      prisma,
      tx,
      objects,
      objectMap,
      plans,
      storage,
    };
  }

  it('creates an independent, checksummed snapshot object', async () => {
    const { service, prisma, tx, objectMap } = makeService();

    await (service as any).copySnapshotItem(backupId, 'lease', {
      id: itemId,
      sourceFileId: itemId,
      sourceObjectKey: 'source-key',
      sourceContentHash: hash,
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: BigInt(bytes.length),
      objectKey: null,
    }, userId, {
      id: itemId,
      objectKey: 'source-key',
      sizeBytes: BigInt(bytes.length),
      contentHash: hash,
    });

    const objectKey = prisma.personalBackupItem.updateMany.mock.calls[0][0].data.objectKey;
    expect(objectKey).toMatch(new RegExp(`^personal-backups/${backupId}/${itemId}/`));
    expect(objectMap.get(objectKey)).toEqual(bytes);
    expect(objectKey).not.toBe('source-key');
    expect(tx.personalBackupItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: PersonalBackupItemStatus.COMPLETED, contentHash: hash }),
    }));
    objectMap.delete('source-key');
    expect(objectMap.get(objectKey)).toEqual(bytes);
  });

  it('uses persistent file IDs for a manual backup when no one-off IDs are sent', async () => {
    const selectedFileId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const { service, prisma, tx } = makeService();
    prisma.personalBackupSettings.upsert.mockResolvedValue({
      ...settings,
      includeFileIds: [selectedFileId],
    });
    prisma.storedFile.findMany.mockResolvedValue([{
      id: selectedFileId,
      objectKey: 'selected-object',
      originalName: 'selected.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 16n,
      contentHash: hash,
      updatedAt: new Date(),
    }]);

    await service.create(userId, {});

    expect(prisma.storedFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: [selectedFileId] } }),
    }));
    expect(tx.personalBackupSession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        files: { create: [expect.objectContaining({ sourceFileId: selectedFileId })] },
      }),
    }));
  });

  it('backs up files in selected folders and all descendant folders without expanding IDs in application memory', async () => {
    const rootFolderId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const directFileId = 'a4f45610-1330-487e-95b3-49b90921fef4';
    const nestedFileId = 'b4f45610-1330-487e-95b3-49b90921fef4';
    const now = new Date();
    const { service, prisma, tx } = makeService();
    prisma.personalBackupSettings.upsert.mockResolvedValue({
      ...settings,
      includeFolderIds: [rootFolderId],
    });
    prisma.$queryRaw.mockResolvedValue([
      {
        id: directFileId,
        objectKey: 'direct-object',
        originalName: 'direct.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 16n,
        contentHash: hash,
        updatedAt: now,
      },
      {
        id: nestedFileId,
        objectKey: 'nested-object',
        originalName: 'nested.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 18n,
        contentHash: hash,
        updatedAt: now,
      },
    ]);

    await service.create(userId, {});

    const query = prisma.$queryRaw.mock.calls[0][0] as { text: string; values: unknown[] };
    expect(query.text).toContain('WITH RECURSIVE folder_tree');
    expect(query.text).toContain('INNER JOIN folder_tree AS parent');
    expect(query.text).toContain('child."parentFolderId" = parent."id"');
    expect(query.text).toContain('LIMIT $');
    expect(query.values).toContain(rootFolderId);
    expect(prisma.storedFile.findMany).not.toHaveBeenCalled();
    expect(tx.personalBackupSession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        files: {
          create: expect.arrayContaining([
            expect.objectContaining({ sourceFileId: directFileId }),
            expect.objectContaining({ sourceFileId: nestedFileId }),
          ]),
        },
      }),
    }));
  });

  it('keeps an explicit empty one-off file list empty even when folder subtrees are selected', async () => {
    const { service, prisma, tx } = makeService();
    prisma.personalBackupSettings.upsert.mockResolvedValue({
      ...settings,
      includeFolderIds: ['c3f45610-1330-487e-95b3-49b90921fef4'],
    });

    await service.create(userId, { fileIds: [] });

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(tx.personalBackupSession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: PersonalBackupStatus.COMPLETED,
        files: { create: [] },
      }),
    }));
  });

  it('returns bounded, owner-scoped file and folder pages in one selector call', async () => {
    const fileCursor = '9c055b4f-0415-4db4-b4b2-b90827d223c4';
    const folderCursor = '77c2bd0b-d8e4-4f4f-abf0-882098671a54';
    const firstFileId = 'a4f45610-1330-487e-95b3-49b90921fef4';
    const secondFileId = 'b4f45610-1330-487e-95b3-49b90921fef4';
    const firstFolderId = 'c4f45610-1330-487e-95b3-49b90921fef4';
    const secondFolderId = 'd4f45610-1330-487e-95b3-49b90921fef4';
    const now = new Date();
    const { service, prisma } = makeService();
    prisma.storedFile.findMany.mockResolvedValue([
      { id: firstFileId, originalName: 'one.pdf', mimeType: 'application/pdf', sizeBytes: 12n, folderId: null, createdAt: now, updatedAt: now },
      { id: secondFileId, originalName: 'two.pdf', mimeType: 'application/pdf', sizeBytes: 13n, folderId: null, createdAt: now, updatedAt: now },
    ]);
    prisma.folder.findMany.mockResolvedValue([
      { id: firstFolderId, name: 'One', parentFolderId: null, createdAt: now, updatedAt: now },
      { id: secondFolderId, name: 'Two', parentFolderId: null, createdAt: now, updatedAt: now },
    ]);

    const result = await service.selection(userId, { limit: 1, fileCursor, folderCursor });

    expect(prisma.storedFile.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.folder.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.storedFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId,
        workspaceId: null,
        eventId: null,
        deletedAt: null,
        status: 'READY',
        encrypted: false,
        id: { gt: fileCursor },
      }),
      take: 2,
    }));
    expect(prisma.folder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId, workspaceId: null, id: { gt: folderCursor } },
      take: 2,
    }));
    expect(result).toMatchObject({
      files: [{ id: firstFileId, name: 'one.pdf', sizeBytes: '12' }],
      folders: [{ id: firstFolderId, name: 'One' }],
      pagination: {
        limit: 1,
        hasMoreFiles: true,
        nextFileCursor: firstFileId,
        hasMoreFolders: true,
        nextFolderCursor: firstFolderId,
      },
    });
  });

  it('rejects persistent IDs that are not eligible personal files', async () => {
    const selectedFileId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const { service, prisma } = makeService();

    await expect(service.updateSettings(userId, { includeFileIds: [selectedFileId] }))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.storedFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId,
        workspaceId: null,
        eventId: null,
        deletedAt: null,
        status: 'READY',
        encrypted: false,
        id: { in: [selectedFileId] },
      }),
    }));
  });

  it('persists a de-duplicated eligible file selection in settings', async () => {
    const selectedFileId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const { service, prisma } = makeService();
    prisma.storedFile.findMany.mockResolvedValue([{ id: selectedFileId }]);
    prisma.personalBackupSettings.update.mockResolvedValue({
      ...settings,
      includeFileIds: [selectedFileId],
    });

    const result = await service.updateSettings(userId, {
      includeFileIds: [selectedFileId, selectedFileId],
    });

    expect(prisma.personalBackupSettings.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ includeFileIds: [selectedFileId] }),
    }));
    expect(result.includeFileIds).toEqual([selectedFileId]);
  });

  it('uses persistent file IDs for scheduled backups and never broadens a stale selection', async () => {
    const selectedFileId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const { service, prisma } = makeService();
    const scheduledSettings = {
      ...settings,
      userId,
      mode: 'automatic',
      nextBackupAt: new Date(Date.now() - 60_000),
      includeFileIds: [selectedFileId],
    };
    prisma.personalBackupSettings.findMany.mockResolvedValue([scheduledSettings]);
    prisma.storedFile.findMany.mockResolvedValue([]);

    await (service as any).enqueueScheduledBackups();

    expect(prisma.storedFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: [selectedFileId] } }),
    }));
    expect(prisma.personalBackupSession.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: PersonalBackupStatus.COMPLETED,
        files: { create: [] },
      }),
    }));
  });

  it('keeps explicit POST fileIds as a one-off selection over persistent IDs', async () => {
    const persistentFileId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const requestedFileId = 'a4f45610-1330-487e-95b3-49b90921fef4';
    const { service, prisma } = makeService();
    prisma.personalBackupSettings.upsert.mockResolvedValue({
      ...settings,
      includeFileIds: [persistentFileId],
    });
    prisma.storedFile.findMany.mockResolvedValue([{
      id: requestedFileId,
      objectKey: 'requested-object',
      originalName: 'requested.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 16n,
      contentHash: hash,
      updatedAt: new Date(),
    }]);

    await service.create(userId, { fileIds: [requestedFileId] });

    expect(prisma.storedFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: [requestedFileId] } }),
    }));
  });

  it('marks an unavailable source failed and releases its reservation', async () => {
    const { service, prisma, tx } = makeService();
    prisma.personalBackupSession.updateMany.mockResolvedValue({ count: 1 });
    prisma.personalBackupItem.findMany.mockResolvedValue([{
      id: itemId,
      sourceFileId: itemId,
      sourceObjectKey: 'deleted-source',
      sourceContentHash: null,
      name: 'old.txt',
      mimeType: 'text/plain',
      sizeBytes: 8n,
      objectKey: null,
    }]);
    prisma.personalBackupSession.findUniqueOrThrow.mockResolvedValue({ userId });
    prisma.storedFile.findFirst.mockResolvedValue(null);
    prisma.personalBackupItem.findFirst.mockResolvedValue({ sizeBytes: 8n, objectKey: null });
    tx.personalBackupSession.findFirst
      .mockResolvedValueOnce({ userId })
      .mockResolvedValueOnce({ userId, reservedBytes: 0n });
    tx.personalBackupItem.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);

    await (service as any).claimAndProcess(backupId);

    expect(tx.personalBackupItem.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: PersonalBackupItemStatus.FAILED }),
    }));
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageReservedBytes: { decrement: 8n } },
    }));
    expect(tx.personalBackupSession.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: PersonalBackupStatus.FAILED }),
    }));
  });

  it('batches worker source reads and reuses the claimed session context', async () => {
    const secondItemId = 'cab3d3f0-8427-4e8d-81ab-62680e88ec54';
    const { service, prisma, objects } = makeService();
    objects.get.mockImplementation(async (key: string) => ({
      body: Readable.from([bytes]),
    }));
    prisma.personalBackupSession.updateMany.mockResolvedValue({ count: 1 });
    prisma.personalBackupItem.findMany.mockResolvedValue([
      {
        id: itemId,
        sourceFileId: itemId,
        sourceObjectKey: 'source-key',
        sourceContentHash: hash,
        name: 'one.txt',
        mimeType: 'text/plain',
        sizeBytes: BigInt(bytes.length),
        objectKey: null,
      },
      {
        id: secondItemId,
        sourceFileId: secondItemId,
        sourceObjectKey: 'source-key-two',
        sourceContentHash: hash,
        name: 'two.txt',
        mimeType: 'text/plain',
        sizeBytes: BigInt(bytes.length),
        objectKey: null,
      },
    ]);
    prisma.storedFile.findMany.mockResolvedValue([
      { id: itemId, objectKey: 'source-key', sizeBytes: BigInt(bytes.length), contentHash: hash },
      { id: secondItemId, objectKey: 'source-key-two', sizeBytes: BigInt(bytes.length), contentHash: hash },
    ]);
    await (service as any).claimAndProcess(backupId);

    expect(prisma.storedFile.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.storedFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: [itemId, secondItemId] }, userId }),
    }));
    expect(prisma.storedFile.findFirst).not.toHaveBeenCalled();
    expect(prisma.personalBackupSession.findUniqueOrThrow).toHaveBeenCalledTimes(1);
    expect(objects.get).toHaveBeenCalledWith('source-key');
    expect(objects.get).toHaveBeenCalledWith('source-key-two');
  });

  it('never restores over a name collision and verifies copied bytes', async () => {
    const { service, prisma, storage, objectMap } = makeService();
    objectMap.set('backup-object', bytes);
    prisma.personalBackupSession.findFirst.mockResolvedValue({ id: backupId });
    prisma.personalBackupItem.findMany.mockResolvedValue([{
      id: itemId,
      objectKey: 'backup-object',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      sizeBytes: BigInt(bytes.length),
      contentHash: hash,
    }]);
    prisma.storedFile.findMany.mockResolvedValue([
      { originalName: 'report.pdf' },
      { originalName: 'report (restored 1).pdf' },
    ]);
    storage.upload.mockImplementation(async (_userId: string, file: { originalname: string; path: string }) => ({
      originalName: file.originalname,
      bytes: await readFile(file.path),
    }));

    const result = await service.restore(userId, backupId, { fileIds: [itemId] });

    const restoredFile = result.files[0] as unknown as { originalName: string; bytes: Buffer };
    expect(restoredFile.originalName).toBe('report (restored 2).pdf');
    expect(restoredFile.bytes).toEqual(bytes);
    expect(prisma.notification.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { sourceKey: expect.stringMatching(/^personal-backup-restore:/) },
      create: expect.objectContaining({
        type: 'PERSONAL_BACKUP_RESTORE_COMPLETED',
        message: 'Successfully restored 1 file from your backup.',
        metadata: expect.objectContaining({ backupId, status: 'completed', requestedCount: 1, restoredCount: 1, failedCount: 0 }),
      }),
    }));
    const sourceKey = prisma.notification.upsert.mock.calls[0][0].where.sourceKey;
    await (service as any).notifyRestoreOutcome(userId, backupId, { fileIds: [itemId] }, result);
    expect(prisma.notification.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.notification.upsert.mock.calls[1][0].where.sourceKey).toBe(sourceKey);
  });

  it('batches restore name reads while reserving distinct names for each selected item', async () => {
    const secondItemId = 'cab3d3f0-8427-4e8d-81ab-62680e88ec54';
    const { service, prisma, storage, objectMap } = makeService();
    objectMap.set('backup-object-1', bytes);
    objectMap.set('backup-object-2', bytes);
    prisma.personalBackupSession.findFirst.mockResolvedValue({ id: backupId });
    prisma.personalBackupItem.findMany.mockResolvedValue([
      { id: itemId, objectKey: 'backup-object-1', name: 'report.pdf', mimeType: 'application/pdf', sizeBytes: BigInt(bytes.length), contentHash: hash },
      { id: secondItemId, objectKey: 'backup-object-2', name: 'report.pdf', mimeType: 'application/pdf', sizeBytes: BigInt(bytes.length), contentHash: hash },
    ]);
    prisma.storedFile.findMany.mockResolvedValue([{ originalName: 'report.pdf' }]);
    storage.upload.mockImplementation(async (_userId: string, file: { originalname: string }) => ({
      originalName: file.originalname,
    }));

    const result = await service.restore(userId, backupId, { fileIds: [itemId, secondItemId] });

    expect(result.files).toEqual([
      { originalName: 'report (restored 1).pdf' },
      { originalName: 'report (restored 2).pdf' },
    ]);
    expect(prisma.storedFile.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.personalBackupRestoreReservation.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.personalBackupRestoreReservation.create).toHaveBeenCalledTimes(2);
  });

  it('reports partial restore results by backup item without exposing storage errors', async () => {
    const secondItemId = 'cab3d3f0-8427-4e8d-81ab-62680e88ec54';
    const { service, prisma, storage, objectMap } = makeService();
    objectMap.set('backup-object-1', bytes);
    objectMap.set('backup-object-2', bytes);
    prisma.personalBackupSession.findFirst.mockResolvedValue({ id: backupId });
    prisma.personalBackupItem.findMany.mockResolvedValue([
      { id: itemId, objectKey: 'backup-object-1', name: 'one.txt', mimeType: 'text/plain', sizeBytes: BigInt(bytes.length), contentHash: hash },
      { id: secondItemId, objectKey: 'backup-object-2', name: 'two.txt', mimeType: 'text/plain', sizeBytes: BigInt(bytes.length), contentHash: hash },
    ]);
    prisma.storedFile.findMany.mockResolvedValue([]);
    storage.upload
      .mockResolvedValueOnce({ id: 'restored-file-1' })
      .mockRejectedValueOnce(new Error('private storage diagnostic'));

    const result = await service.restore(userId, backupId, { fileIds: [itemId, secondItemId] });

    expect(result).toMatchObject({
      status: 'partial',
      files: [{ id: 'restored-file-1' }],
      restoredFiles: [{ backupItemId: itemId, file: { id: 'restored-file-1' } }],
      failedFileIds: [secondItemId],
      failures: [{ backupItemId: secondItemId, code: 'RESTORE_FAILED' }],
    });
    expect(prisma.notification.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        type: 'PERSONAL_BACKUP_RESTORE_PARTIAL',
        message: 'Restored 1 of 2 selected files; 1 could not be restored.',
        metadata: expect.objectContaining({ status: 'partial', requestedCount: 2, restoredCount: 1, failedCount: 1 }),
      }),
    }));
    expect(JSON.stringify(result)).not.toContain('private storage diagnostic');
  });

  it('sends an accurate failure notification when no restore items succeed', async () => {
    const { service, prisma, storage, objectMap } = makeService();
    objectMap.set('backup-object', bytes);
    prisma.personalBackupSession.findFirst.mockResolvedValue({ id: backupId });
    prisma.personalBackupItem.findMany.mockResolvedValue([{
      id: itemId,
      objectKey: 'backup-object',
      name: 'one.txt',
      mimeType: 'text/plain',
      sizeBytes: BigInt(bytes.length),
      contentHash: hash,
    }]);
    prisma.storedFile.findMany.mockResolvedValue([]);
    storage.upload.mockRejectedValue(new Error('storage offline'));

    const result = await service.restore(userId, backupId, { fileIds: [itemId] });

    expect(result.status).toBe('failed');
    expect(prisma.notification.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({
        type: 'PERSONAL_BACKUP_RESTORE_FAILED',
        message: 'Restore failed: none of the 1 selected files could be restored.',
        metadata: expect.objectContaining({ status: 'failed', requestedCount: 1, restoredCount: 0, failedCount: 1 }),
      }),
    }));
  });

  it('does not send restore notifications when the user has disabled them', async () => {
    const { service, prisma, storage, objectMap } = makeService();
    objectMap.set('backup-object', bytes);
    prisma.personalBackupSettings.findUnique.mockResolvedValue({ notificationsEnabled: false });
    prisma.personalBackupSession.findFirst.mockResolvedValue({ id: backupId });
    prisma.personalBackupItem.findMany.mockResolvedValue([{
      id: itemId,
      objectKey: 'backup-object',
      name: 'one.txt',
      mimeType: 'text/plain',
      sizeBytes: BigInt(bytes.length),
      contentHash: hash,
    }]);
    prisma.storedFile.findMany.mockResolvedValue([]);
    storage.upload.mockResolvedValue({ id: 'restored-file' });

    await service.restore(userId, backupId, { fileIds: [itemId] });

    expect(prisma.notification.upsert).not.toHaveBeenCalled();
  });

  it('rejects attempts to access another user’s backup', async () => {
    const { service, prisma, objects } = makeService();
    prisma.personalBackupItem.findFirst.mockResolvedValue(null);
    await expect(service.download(userId, backupId, itemId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.preview(userId, backupId, itemId)).rejects.toBeInstanceOf(NotFoundException);
    expect(objects.get).not.toHaveBeenCalled();
  });

  it('only serves approved media types inline in backup previews', async () => {
    const { service, prisma } = makeService();
    prisma.personalBackupItem.findFirst.mockResolvedValue({
      objectKey: 'backup-object',
      name: 'document.html',
      mimeType: 'text/html',
      sizeBytes: 12n,
    });

    const preview = await service.preview(userId, backupId, itemId);

    expect(preview.inline).toBe(false);
    expect(preview.mimeType).toBe('text/html');
  });

  it('creates one in-app notification when a backup completes and notifications are enabled', async () => {
    const { service, tx } = makeService();
    tx.personalBackupSession.findFirst.mockResolvedValue({ userId, reservedBytes: 0n });
    tx.personalBackupItem.count.mockResolvedValue(0);

    await (service as any).finishSession(backupId, 'lease');

    expect(tx.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId,
        type: 'PERSONAL_BACKUP_COMPLETED',
        sourceKey: `personal-backup:${backupId}:completed`,
        metadata: { backupId },
      }),
    });
  });

  it('does not create backup notifications when the user has disabled them', async () => {
    const { service, tx } = makeService();
    tx.personalBackupSession.findFirst.mockResolvedValue({ userId, reservedBytes: 0n });
    tx.personalBackupItem.count.mockResolvedValue(0);
    tx.personalBackupSettings.findUnique.mockResolvedValue({ notificationsEnabled: false });

    await (service as any).finishSession(backupId, 'lease');

    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('rejects backup creation when duplicated bytes exceed the storage entitlement', async () => {
    const { service, prisma, plans, tx } = makeService();
    prisma.personalBackupSettings.upsert.mockResolvedValue(settings);
    prisma.storedFile.findMany.mockResolvedValue([{
      id: itemId,
      objectKey: 'source-key',
      originalName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 20n,
      contentHash: hash,
      updatedAt: new Date(),
    }]);
    tx.subscription.findUnique.mockResolvedValue({
      userId,
      plan: 'FREE',
      storageUsedBytes: 90n,
      storageReservedBytes: 0n,
    });
    plans.getEntitlements.mockResolvedValue({ storageLimitBytes: 100n });

    await expect(service.create(userId, {})).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(tx.personalBackupSession.create).not.toHaveBeenCalled();
  });

  it('retention removes old snapshot objects before releasing their quota', async () => {
    const { service, prisma, tx, objects } = makeService();
    prisma.$queryRaw.mockResolvedValue([{ id: backupId }]);
    prisma.personalBackupSession.findMany.mockResolvedValue([{
      id: backupId,
      userId,
      status: PersonalBackupStatus.COMPLETED,
      completedAt: new Date(Date.now() - 10 * 86_400_000),
      sizeBytes: 32n,
      files: [{ objectKey: 'expired-object' }],
      user: { personalBackupSettings: { retentionDays: 7 } },
    }]);

    await (service as any).cleanupExpiredBackups();

    expect(objects.delete).toHaveBeenCalledWith('expired-object');
    expect(tx.personalBackupSession.deleteMany).toHaveBeenCalled();
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ storageUsedBytes: { gte: 32n } }),
      data: { storageUsedBytes: { decrement: 32n } },
    }));
  });

  it('selects expired backups in SQL so old long-retention rows cannot starve newer expired rows', async () => {
    const longRetentionId = 'c3f45610-1330-487e-95b3-49b90921fef4';
    const expiredId = 'a4f45610-1330-487e-95b3-49b90921fef4';
    const { service, prisma, objects } = makeService();
    const oldLongRetention = {
      id: longRetentionId,
      completedAt: new Date(Date.now() - 40 * 86_400_000),
      retentionDays: 365,
    };
    const newerExpired = {
      id: expiredId,
      userId,
      status: PersonalBackupStatus.COMPLETED,
      completedAt: new Date(Date.now() - 10 * 86_400_000),
      sizeBytes: 32n,
      files: [{ objectKey: 'expired-object' }],
      user: { personalBackupSettings: { retentionDays: 7 } },
    };
    const simulatedRows = [
      oldLongRetention,
      {
        id: newerExpired.id,
        completedAt: newerExpired.completedAt,
        retentionDays: newerExpired.user.personalBackupSettings.retentionDays,
      },
    ];
    // Simulate the SQL predicate against mixed per-user retention values.
    prisma.$queryRaw.mockImplementation(async () => {
      const now = Date.now();
      return simulatedRows
        .filter((row) => row.completedAt.getTime() <= now - row.retentionDays * 86_400_000)
        .map(({ id }) => ({ id }));
    });
    prisma.personalBackupSession.findMany.mockResolvedValue([newerExpired]);

    await (service as any).cleanupExpiredBackups();

    const sql = prisma.$queryRaw.mock.calls[0][0] as { text: string; values: unknown[] };
    expect(sql.text).toContain('COALESCE(backup_settings."retentionDays", 30)');
    expect(sql.text).toContain('CURRENT_TIMESTAMP');
    expect(sql.values).toContain(20);
    expect(prisma.personalBackupSession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: [expiredId] } }),
    }));
    expect(objects.delete).toHaveBeenCalledWith('expired-object');
    expect(objects.delete).not.toHaveBeenCalledWith('long-retention-object');
    await expect(prisma.$queryRaw.mock.results[0].value).resolves.toEqual([{ id: expiredId }]);
  });

  it('validates settings enums and limits at the API boundary', () => {
    const invalid = plainToInstance(UpdatePersonalBackupSettingsDto, {
      mode: 'instant',
      frequency: 'hourly',
      retentionDays: 2,
      includeFileIds: ['not-a-uuid'],
    });
    const errors = validateSync(invalid);
    expect(errors.map((error) => error.property)).toEqual(expect.arrayContaining([
      'mode',
      'frequency',
      'retentionDays',
      'includeFileIds',
    ]));
    const overLimitFolders = plainToInstance(UpdatePersonalBackupSettingsDto, {
      includeFolderIds: Array(101).fill('c3f45610-1330-487e-95b3-49b90921fef4'),
    });
    expect(validateSync(overLimitFolders).map((error) => error.property)).toContain('includeFolderIds');
    const invalidSelection = plainToInstance(PersonalBackupSelectionQueryDto, {
      limit: '101',
      fileCursor: 'not-a-uuid',
    });
    expect(validateSync(invalidSelection).map((error) => error.property)).toEqual(
      expect.arrayContaining(['limit', 'fileCursor']),
    );
    const validSelection = plainToInstance(PersonalBackupSelectionQueryDto, { limit: '25' });
    expect(validateSync(validSelection)).toHaveLength(0);
    expect(new BadRequestException()).toBeInstanceOf(Error);
  });
});
