jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    Injectable: () => (target: unknown) => target,
    Logger: class {
      warn() {}
      error() {}
    },
    NotFoundException: MockHttpException,
    PayloadTooLargeException: MockHttpException,
  };
});

import { ConflictException } from '@nestjs/common';
import { VaultMigrationUploadStatus } from '@prisma/client';
import { VaultService } from './vault.service';

describe('VaultService resumable ciphertext uploads', () => {
  const uploadFindFirst = jest.fn();
  const uploadUpdateMany = jest.fn();
  const partFindMany = jest.fn();
  const partFindUnique = jest.fn();
  const partUpsert = jest.fn();
  const partDeleteMany = jest.fn();
  const objects = {
    put: jest.fn().mockResolvedValue(undefined),
    get: jest.fn(),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const tx = {
    vaultMigrationUpload: { updateMany: uploadUpdateMany },
    vaultMigrationPart: { findUnique: partFindUnique, upsert: partUpsert },
  };
  const prisma = {
    vaultMigrationUpload: { findFirst: uploadFindFirst, updateMany: uploadUpdateMany },
    vaultMigrationPart: { findMany: partFindMany, findUnique: partFindUnique, upsert: partUpsert, deleteMany: partDeleteMany },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const service = new VaultService(
    prisma as never,
    objects as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    objects.put.mockResolvedValue(undefined);
    objects.delete.mockResolvedValue(undefined);
  });

  it('stores the measured part size and checksum, without interpreting ciphertext', async () => {
    uploadFindFirst.mockResolvedValue({
      id: 'upload-id',
      expectedSizeBytes: 2n,
      partSizeBytes: 8 * 1024 * 1024,
      status: VaultMigrationUploadStatus.OPEN,
      expiresAt: new Date(Date.now() + 60_000),
    });
    uploadUpdateMany.mockResolvedValue({ count: 1 });
    partFindUnique.mockResolvedValue(null);
    partUpsert.mockResolvedValue({});

    const bytes = Buffer.from([0x00, 0xff]);
    const result = await service.uploadPart('owner-id', 'upload-id', 0, {
      buffer: bytes,
      originalname: 'opaque',
      mimetype: 'application/octet-stream',
      size: bytes.length,
    });

    expect(result).toMatchObject({ uploadId: 'upload-id', partNumber: 0, sizeBytes: '2' });
    expect(objects.put).toHaveBeenCalledWith(expect.stringContaining('/parts/0/'), bytes, 'application/octet-stream');
    expect(partUpsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ uploadId: 'upload-id', partNumber: 0, sizeBytes: 2n }),
    }));
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects finalization when measured part bytes differ from the reservation', async () => {
    uploadFindFirst.mockResolvedValue({
      id: 'upload-id',
      userId: 'owner-id',
      expectedSizeBytes: 4n,
      partSizeBytes: 8 * 1024 * 1024,
      objectKey: 'owner-id/staged/ciphertext',
      status: VaultMigrationUploadStatus.OPEN,
      expiresAt: new Date(Date.now() + 60_000),
      migration: true,
    });
    uploadUpdateMany.mockResolvedValue({ count: 1 });
    partFindMany.mockResolvedValue([{ partNumber: 0, sizeBytes: 3n, objectKey: 'owner-id/part/0' }]);

    await expect(service.finalizeFileUpload('owner-id', 'upload-id'))
      .rejects.toBeInstanceOf(ConflictException);
    expect(objects.get).not.toHaveBeenCalled();
    expect(objects.put).not.toHaveBeenCalled();
    expect(uploadUpdateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ status: VaultMigrationUploadStatus.FINALIZING }),
      data: { status: VaultMigrationUploadStatus.OPEN },
    }));
  });
});
