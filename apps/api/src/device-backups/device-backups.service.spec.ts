jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    NotFoundException: MockHttpException,
    PayloadTooLargeException: MockHttpException,
  };
});

import 'reflect-metadata';
import { DeviceBackupAssetCategory, DeviceBackupAssetStatus, StoredFileStatus } from '@prisma/client';
import { DeviceBackupPlatformInput } from './device-backups.dto';
import { DeviceBackupsService } from './device-backups.service';

const bytes = Buffer.from('camera asset bytes');
const sha256 = 'f'.repeat(64);
const descriptor = {
  deviceId: 'phone-01',
  platform: DeviceBackupPlatformInput.IOS,
  sourceAssetId: 'asset-abc',
  originalName: 'photo.jpg',
  mimeType: 'image/jpeg',
  sha256,
  sizeBytes: String(bytes.length),
  category: DeviceBackupAssetCategory.PHOTO,
};
const uploadFile = {
  buffer: bytes,
  originalname: 'photo.jpg',
  mimetype: 'image/jpeg',
  size: bytes.length,
};

function setup() {
  const prisma: any = {
    deviceBackupSettings: { findUnique: jest.fn().mockResolvedValue(null) },
    deviceBackupAsset: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest.fn().mockResolvedValue({ _count: { _all: 0 }, _sum: { sizeBytes: null } }),
      groupBy: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    storedFile: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const storage: any = { upload: jest.fn().mockResolvedValue({
    id: 'stored-file-id',
    originalName: 'photo.jpg',
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: String(bytes.length),
    folderId: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    initialContentDraft: false,
  }) };
  return { service: new DeviceBackupsService(prisma, storage), prisma, storage };
}

describe('DeviceBackupsService', () => {
  it('stores the upload in StoredFile and returns the ordinary file result', async () => {
    const { service, prisma, storage } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    const result = await service.register('user-id', { ...descriptor, sha256: digest }, uploadFile);

    expect(storage.upload).toHaveBeenCalledWith('user-id', expect.objectContaining({ originalname: 'photo.jpg' }));
    expect(prisma.deviceBackupAsset.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: 'user-id', deviceId: 'phone-01', sourceAssetId: 'asset-abc' }),
    }));
    expect(result).toMatchObject({ id: 'stored-file-id', name: 'photo.jpg', sizeBytes: String(bytes.length), deduplicated: false });
  });

  it('returns an existing stable source asset without uploading it again', async () => {
    const { service, prisma, storage } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    prisma.deviceBackupAsset.findUnique.mockResolvedValue({
      ...descriptor,
      sha256: digest,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.UPLOADED,
      updatedAt: new Date(),
      storedFile: {
        id: 'stored-file-id',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: BigInt(bytes.length),
        folderId: null,
        createdAt: new Date(),
        initialContentDraft: false,
        status: StoredFileStatus.READY,
        deletedAt: null,
        objectKey: 'must-not-be-returned',
      },
    });

    const result = await service.register('user-id', { ...descriptor, sha256: digest }, uploadFile);
    expect(result).toMatchObject({ id: 'stored-file-id', deduplicated: true });
    expect(result).not.toHaveProperty('objectKey');
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('rejects a stable source id reused for different content', async () => {
    const { service, prisma } = setup();
    prisma.deviceBackupAsset.findUnique.mockResolvedValue({
      sha256: 'a'.repeat(64),
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.UPLOADED,
    });
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    await expect(service.register('user-id', { ...descriptor, sha256: digest }, uploadFile))
      .rejects.toThrow('source asset id is already registered');
  });

  it('reuses a matching account checksum and honors the paused setting', async () => {
    const { service, prisma, storage } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    prisma.storedFile.findFirst.mockResolvedValue({
      id: 'existing-file',
      originalName: 'previous-copy.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: BigInt(bytes.length),
      folderId: null,
      createdAt: new Date(),
      initialContentDraft: false,
    });
    const result = await service.register('user-id', { ...descriptor, sha256: digest }, uploadFile);
    expect(result).toMatchObject({ id: 'existing-file', deduplicated: true });
    expect(storage.upload).not.toHaveBeenCalled();

    prisma.deviceBackupSettings.findUnique.mockResolvedValue({ paused: true });
    await expect(service.register('user-id', { ...descriptor, sourceAssetId: 'asset-def', sha256: digest }, uploadFile))
      .rejects.toThrow('paused');
  });

  it('registers new reconciliation descriptors as pending, then resolves account-file matches', async () => {
    const { service, prisma, storage } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    const pending = {
      id: 'asset-row',
      ...descriptor,
      sha256: digest,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.PENDING,
      progressPercent: 0,
      storedFileId: null,
      storedFile: null,
    };
    const uploaded = {
      ...pending,
      status: DeviceBackupAssetStatus.UPLOADED,
      progressPercent: 100,
      storedFileId: 'existing-file',
      storedFile: {
        userId: 'user-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
    };
    prisma.deviceBackupAsset.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pending])
      .mockResolvedValueOnce([uploaded]);
    prisma.storedFile.findMany.mockResolvedValueOnce([{
      id: 'existing-file',
      contentHash: digest,
      sizeBytes: BigInt(bytes.length),
    }]);

    const result = await service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets: [{ ...descriptor, sha256: digest }],
    });

    expect(result.assets).toEqual([{
      sourceAssetId: descriptor.sourceAssetId,
      status: DeviceBackupAssetStatus.UPLOADED,
      uploaded: true,
      progressPercent: 100,
      storedFileId: 'existing-file',
    }]);
    expect(prisma.deviceBackupAsset.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({
        userId: 'user-id',
        status: DeviceBackupAssetStatus.PENDING,
        sourceAssetId: descriptor.sourceAssetId,
      })],
      skipDuplicates: true,
    }));
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const query = prisma.$executeRaw.mock.calls[0][0];
    expect(query.sql).toContain('UPDATE "DeviceBackupAsset"');
    expect(query.sql).toContain('IS NOT DISTINCT FROM');
    expect(query.values).toContain('existing-file');
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('returns pending status for new assets without matching account files', async () => {
    const { service, prisma } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    prisma.deviceBackupAsset.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        id: 'asset-row',
        ...descriptor,
        sha256: digest,
        sizeBytes: BigInt(bytes.length),
        status: DeviceBackupAssetStatus.PENDING,
        progressPercent: 0,
        storedFileId: null,
        storedFile: null,
      }]);

    const result = await service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets: [{ ...descriptor, sha256: digest }],
    });

    expect(result.assets).toEqual([{
      sourceAssetId: descriptor.sourceAssetId,
      status: DeviceBackupAssetStatus.PENDING,
      uploaded: false,
      progressPercent: 0,
      storedFileId: null,
    }]);
    expect(prisma.deviceBackupAsset.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ status: DeviceBackupAssetStatus.PENDING })],
      skipDuplicates: true,
    }));
  });

  it('rejects reconciliation while paused before registering any assets', async () => {
    const { service, prisma } = setup();
    prisma.deviceBackupSettings.findUnique.mockResolvedValue({ paused: true });

    await expect(service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets: [{ ...descriptor }],
    })).rejects.toThrow('Device backup is paused');

    expect(prisma.deviceBackupAsset.findMany).not.toHaveBeenCalled();
    expect(prisma.deviceBackupAsset.createMany).not.toHaveBeenCalled();
    expect(prisma.storedFile.findMany).not.toHaveBeenCalled();
  });

  it('clears a failed state when reconcile finds a matching READY account file', async () => {
    const { service, prisma } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    const failed = {
      id: 'asset-row',
      ...descriptor,
      sha256: digest,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.FAILED,
      progressPercent: 0,
      storedFileId: null,
      storedFile: null,
    };
    const uploaded = {
      ...failed,
      status: DeviceBackupAssetStatus.UPLOADED,
      progressPercent: 100,
      storedFileId: 'ready-file',
      storedFile: {
        userId: 'user-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
    };
    prisma.deviceBackupAsset.findMany
      .mockResolvedValueOnce([failed])
      .mockResolvedValueOnce([failed])
      .mockResolvedValueOnce([uploaded]);
    prisma.storedFile.findMany.mockResolvedValueOnce([{
      id: 'ready-file',
      contentHash: digest,
      sizeBytes: BigInt(bytes.length),
    }]);

    const result = await service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets: [{ ...descriptor, sha256: digest }],
    });

    expect(result.assets[0]).toMatchObject({
      status: DeviceBackupAssetStatus.UPLOADED,
      uploaded: true,
      storedFileId: 'ready-file',
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('updates all 200 matched assets with one parameterized SQL statement', async () => {
    const { service, prisma } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    const assets = Array.from({ length: 200 }, (_, index) => ({
      sourceAssetId: `asset-${index}`,
      sha256: digest,
      originalName: `photo-${index}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: String(bytes.length),
      category: DeviceBackupAssetCategory.PHOTO,
    }));
    const records = assets.map((asset, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      ...asset,
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.PENDING,
      progressPercent: 0,
      storedFileId: null,
      storedFile: null,
    }));
    const refreshedRecords = records.map((record) => ({
      ...record,
      status: DeviceBackupAssetStatus.UPLOADED,
      progressPercent: 100,
      storedFileId: '00000000-0000-4000-8000-999999999999',
      storedFile: {
        userId: 'user-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
    }));
    prisma.deviceBackupAsset.findMany
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce(records)
      .mockResolvedValueOnce(refreshedRecords);
    prisma.storedFile.findMany.mockResolvedValueOnce([{
      id: '00000000-0000-4000-8000-999999999999',
      contentHash: digest,
      sizeBytes: BigInt(bytes.length),
    }]);

    const result = await service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets,
    });

    expect(result.assets).toHaveLength(200);
    expect(result.assets.every((asset) => asset.status === DeviceBackupAssetStatus.UPLOADED)).toBe(true);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const query = prisma.$executeRaw.mock.calls[0][0];
    expect(query.sql).toContain('FROM (VALUES');
    expect(query.sql).toContain('asset."userId" = changes."userId"');
    expect(query.sql).toContain('asset."status" = changes."expectedStatus"');
    expect(query.sql).toContain('IS NOT DISTINCT FROM changes."expectedStoredFileId"');
    expect(query.values).toHaveLength(200 * 7);
    expect(prisma.deviceBackupAsset.updateMany).not.toHaveBeenCalled();
  });

  it('preserves uploaded mappings on repeat reconcile unless their stored file was deleted', async () => {
    const { service, prisma } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    const uploaded = {
      id: 'asset-row',
      ...descriptor,
      sha256: digest,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.UPLOADED,
      progressPercent: 100,
      storedFileId: 'existing-file',
      storedFile: {
        userId: 'user-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
    };
    prisma.deviceBackupAsset.findMany.mockResolvedValueOnce([uploaded]).mockResolvedValueOnce([uploaded]);
    prisma.storedFile.findMany.mockResolvedValueOnce([]);

    const result = await service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets: [{ ...descriptor, sha256: digest }],
    });

    expect(result.assets[0]).toMatchObject({
      status: DeviceBackupAssetStatus.UPLOADED,
      uploaded: true,
      storedFileId: 'existing-file',
    });
    expect(prisma.deviceBackupAsset.createMany).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('returns a deleted upload to pending when no replacement account file exists', async () => {
    const { service, prisma } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    const deletedUpload = {
      id: 'asset-row',
      ...descriptor,
      sha256: digest,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.UPLOADED,
      progressPercent: 100,
      storedFileId: 'deleted-file',
      storedFile: {
        userId: 'user-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: new Date(),
      },
    };
    const pending = {
      ...deletedUpload,
      status: DeviceBackupAssetStatus.PENDING,
      progressPercent: 0,
      storedFileId: null,
      storedFile: null,
    };
    prisma.deviceBackupAsset.findMany.mockResolvedValueOnce([deletedUpload]).mockResolvedValueOnce([deletedUpload]).mockResolvedValueOnce([pending]);
    prisma.storedFile.findMany.mockResolvedValueOnce([]);

    const result = await service.reconcile('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      assets: [{ ...descriptor, sha256: digest }],
    });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const query = prisma.$executeRaw.mock.calls[0][0];
    expect(query.values).toContain('deleted-file');
    expect(query.values).toContain(DeviceBackupAssetStatus.PENDING);
    expect(result.assets[0]).toMatchObject({
      status: DeviceBackupAssetStatus.PENDING,
      uploaded: false,
      progressPercent: 0,
      storedFileId: null,
    });
  });

  it('records client-reported progress without blocking a later registration claim', async () => {
    const { service, prisma } = setup();
    const result = await service.reportProgress('user-id', { ...descriptor, progressPercent: 42 });
    expect(result.progressPercent).toBe(42);
    expect(prisma.deviceBackupAsset.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: DeviceBackupAssetStatus.PENDING, progressPercent: 42 }),
    }));
  });

  it('marks a scoped pending asset failed idempotently after native upload failure', async () => {
    const { service, prisma } = setup();
    prisma.deviceBackupAsset.findUnique
      .mockResolvedValueOnce({ sourceAssetId: descriptor.sourceAssetId, status: DeviceBackupAssetStatus.FAILED })
      .mockResolvedValueOnce({ sourceAssetId: descriptor.sourceAssetId, status: DeviceBackupAssetStatus.FAILED });
    const failure = {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      sourceAssetId: descriptor.sourceAssetId,
    };

    const first = await service.reportFailure('user-id', failure);
    const repeated = await service.reportFailure('user-id', failure);

    expect(first).toEqual({ sourceAssetId: descriptor.sourceAssetId, status: DeviceBackupAssetStatus.FAILED });
    expect(repeated).toEqual(first);
    expect(prisma.deviceBackupAsset.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: expect.objectContaining({
        userId: 'user-id',
        deviceId: descriptor.deviceId,
        platform: descriptor.platform,
        sourceAssetId: descriptor.sourceAssetId,
        status: { in: [DeviceBackupAssetStatus.PENDING, DeviceBackupAssetStatus.UPLOADING, DeviceBackupAssetStatus.FAILED] },
      }),
      data: { status: DeviceBackupAssetStatus.FAILED, progressPercent: 0 },
    }));
  });

  it('does not mark an already uploaded asset failed', async () => {
    const { service, prisma } = setup();
    prisma.deviceBackupAsset.findUnique.mockResolvedValue({
      sourceAssetId: descriptor.sourceAssetId,
      status: DeviceBackupAssetStatus.UPLOADED,
    });

    const result = await service.reportFailure('user-id', {
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      sourceAssetId: descriptor.sourceAssetId,
    });

    expect(result.status).toBe(DeviceBackupAssetStatus.UPLOADED);
    expect(prisma.deviceBackupAsset.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: [DeviceBackupAssetStatus.PENDING, DeviceBackupAssetStatus.UPLOADING, DeviceBackupAssetStatus.FAILED] },
      }),
    }));
  });

  it('persists failed uploads and lets the same account retry the same source asset', async () => {
    const { service, prisma, storage } = setup();
    const digest = await import('node:crypto').then(({ createHash }) => createHash('sha256').update(bytes).digest('hex'));
    storage.upload.mockRejectedValueOnce(new Error('storage unavailable'));

    await expect(service.register('user-id', { ...descriptor, sha256: digest }, uploadFile))
      .rejects.toThrow('storage unavailable');

    expect(prisma.deviceBackupAsset.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'user-id',
        deviceId: descriptor.deviceId,
        platform: descriptor.platform,
        sourceAssetId: descriptor.sourceAssetId,
      }),
      data: { status: DeviceBackupAssetStatus.FAILED, progressPercent: 0 },
    }));

    prisma.deviceBackupAsset.findUnique.mockResolvedValue({
      ...descriptor,
      sha256: digest,
      sizeBytes: BigInt(bytes.length),
      status: DeviceBackupAssetStatus.FAILED,
      updatedAt: new Date(0),
      storedFile: null,
    });
    const result = await service.register('user-id', { ...descriptor, sha256: digest }, uploadFile);

    expect(prisma.deviceBackupAsset.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ OR: expect.arrayContaining([{ status: DeviceBackupAssetStatus.FAILED }]) }),
      data: { status: DeviceBackupAssetStatus.UPLOADING, progressPercent: 0 },
    }));
    expect(result).toMatchObject({ id: 'stored-file-id', deduplicated: false });
  });

  it('returns per-category totals, in-progress, uploaded, and failed dashboard counts', async () => {
    const { service, prisma } = setup();
    prisma.deviceBackupAsset.count
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1);
    prisma.deviceBackupAsset.aggregate.mockResolvedValueOnce({
      _count: { _all: 1 },
      _sum: { sizeBytes: BigInt(123) },
    });
    prisma.deviceBackupAsset.groupBy
      .mockResolvedValueOnce([
        { category: DeviceBackupAssetCategory.PHOTO, status: DeviceBackupAssetStatus.UPLOADED, _count: { _all: 1 } },
        { category: DeviceBackupAssetCategory.PHOTO, status: DeviceBackupAssetStatus.PENDING, _count: { _all: 1 } },
        { category: DeviceBackupAssetCategory.DOCUMENT, status: DeviceBackupAssetStatus.FAILED, _count: { _all: 2 } },
      ])
      .mockResolvedValueOnce([
        { category: DeviceBackupAssetCategory.PHOTO, _count: { _all: 1 } },
      ]);

    const result = await service.dashboard('user-id');

    expect(result).toMatchObject({
      totalAssets: 4,
      uploadedAssets: 1,
      uploadedBytes: '123',
      inProgressAssets: 2,
      failedAssets: 1,
      categoryCounts: {
        PHOTO: { totalAssets: 2, uploadedAssets: 1, inProgressAssets: 1, failedAssets: 0 },
        DOCUMENT: { totalAssets: 2, uploadedAssets: 0, inProgressAssets: 0, failedAssets: 2 },
        VIDEO: { totalAssets: 0, uploadedAssets: 0, inProgressAssets: 0, failedAssets: 0 },
      },
    });
    expect(prisma.deviceBackupAsset.groupBy).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { userId: 'user-id' },
    }));
    expect(prisma.deviceBackupAsset.groupBy).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ userId: 'user-id', status: DeviceBackupAssetStatus.UPLOADED }),
    }));
  });

  it('redacts credential-like keys from returned metadata', async () => {
    const { service, prisma } = setup();
    prisma.deviceBackupAsset.findMany.mockResolvedValue([{
      id: 'asset-row',
      deviceId: descriptor.deviceId,
      platform: descriptor.platform,
      sourceAssetId: descriptor.sourceAssetId,
      originalName: descriptor.originalName,
      mimeType: descriptor.mimeType,
      category: descriptor.category,
      sizeBytes: BigInt(bytes.length),
      sha256,
      metadata: { camera: { lens: 'wide', accessToken: 'do-not-return' } },
      status: DeviceBackupAssetStatus.PENDING,
      progressPercent: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      storedFileId: null,
    }]);

    const result = await service.history('user-id');
    expect(result.items[0].metadata).toEqual({ camera: { lens: 'wide' } });
  });
});
