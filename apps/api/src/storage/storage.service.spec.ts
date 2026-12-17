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
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    Logger: class {
      warn() {}
      debug() {}
      error() {}
    },
    NotFoundException: MockHttpException,
    PayloadTooLargeException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
  };
});

import { PayloadTooLargeException } from '@nestjs/common';
import { FileCategory, StoredFileStatus, StoredFileUploadSource } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { assertSameFileExtension, parseUploadDirectoryPath, StorageService } from './storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from './object-storage.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { fileEtag } from './file-etag';

describe('replacement file extension validation', () => {
  it('accepts a matching extension regardless of case', () => {
    expect(() => assertSameFileExtension('report.DOCX', 'edited-report.docx')).not.toThrow();
  });

  it('rejects a different or missing extension', () => {
    expect(() => assertSameFileExtension('report.docx', 'report.pdf')).toThrow('same file extension');
    expect(() => assertSameFileExtension('report.docx', 'report')).toThrow('same file extension');
  });
});

describe('folder-relative upload paths', () => {
  it('extracts nested directory names and rejects traversal or absolute paths', () => {
    expect(parseUploadDirectoryPath('Trip 2026/Day 1/photo.jpg')).toEqual(['Trip 2026', 'Day 1']);
    expect(parseUploadDirectoryPath('photo.jpg')).toEqual([]);
    expect(() => parseUploadDirectoryPath('../private/photo.jpg')).toThrow('folder-relative path is invalid');
    expect(() => parseUploadDirectoryPath('/private/photo.jpg')).toThrow('folder-relative path is invalid');
    expect(() => parseUploadDirectoryPath('C:/private/photo.jpg')).toThrow('folder-relative path is invalid');
  });
});

describe('StorageService quota-safe uploads', () => {
  const fileRow = {
    id: 'file-id',
    userId: 'owner-id',
    fileRequestId: null,
    objectKey: 'owner-id/random-key',
    originalName: 'pending',
    mimeType: 'application/octet-stream',
    ocrText: null,
    expiryDate: null,
    sizeBytes: 12n,
    folderId: null,
    scanSourceFileId: null,
    workspaceId: null,
    eventId: null,
    status: StoredFileStatus.UPLOADING,
    uploadSource: StoredFileUploadSource.STANDARD,
    quotaReserved: true,
    isFavorite: false,
    initialContentDraft: false,
    contentHash: null,
    category: FileCategory.OTHER,
    tags: [],
    encryptedMetadata: null,
    encryptionNonce: null,
    encryptedFileKeyEnvelope: null,
    vaultMetadataVersion: null,
    encrypted: false,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const transactionClient = {
    vaultAccount: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    ambassadorReferral: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    ambassadorCommission: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    event: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    folder: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'created-folder-id' }),
      count: jest.fn().mockResolvedValue(0),
      delete: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({
        id: 'folder-id',
        name: 'Reports',
        parentFolderId: 'target-id',
        createdAt: new Date(),
      }),
    },
    subscription: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'subscription-id',
        plan: 'FREE',
        storageUsedBytes: 20n,
        storageReservedBytes: 0n,
        storageLimitBytes: 100n,
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
    storedFile: {
      create: jest.fn().mockResolvedValue(fileRow),
      findFirst: jest.fn().mockResolvedValue(fileRow),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'file-id',
        originalName: 'passport.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 12n,
        folderId: null,
        createdAt: fileRow.createdAt,
      }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      delete: jest.fn().mockResolvedValue(fileRow),
      count: jest.fn().mockResolvedValue(0),
    },
    storedFileVersion: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const folderFindMany = jest.fn().mockResolvedValue([]);
  const storedFileFindMany = jest.fn().mockResolvedValue([]);
  const subscriptionFindUnique = jest.fn().mockResolvedValue({
    id: 'subscription-id',
    plan: 'FREE',
    storageUsedBytes: 20n,
    storageReservedBytes: 0n,
  });
  const prisma = {
    subscription: { findUnique: subscriptionFindUnique },
    storedFileVersion: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
    },
    folder: {
      findMany: folderFindMany,
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    storedFile: {
      findMany: storedFileFindMany,
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    $transaction: jest.fn(async (callback: (tx: typeof transactionClient) => unknown) => callback(transactionClient)),
  } as unknown as PrismaService;
  const objects = {
    assertConfigured: jest.fn(),
    put: jest.fn().mockResolvedValue(undefined),
    putAndHash: jest.fn(async (_key: string, body: Buffer | { buffer?: Buffer; path?: string }) => {
      const contents = Buffer.isBuffer(body)
        ? body
        : Buffer.isBuffer(body.buffer)
          ? body.buffer
          : body.path
            ? await readFile(body.path)
            : Buffer.alloc(0);
      return createHash('sha256').update(contents).digest('hex');
    }),
    delete: jest.fn().mockResolvedValue(undefined),
    get: jest.fn(),
  } as unknown as ObjectStorageService;
  const planCatalogue = {
    currentPlan: jest.fn(async (subscription: { plan: string }) => subscription.plan),
    getEntitlements: jest.fn().mockResolvedValue({
      staffLimit: 3,
      activeEventLimit: 3,
      storageLimitBytes: 100n,
      maxUploadBytes: 100 * 1024 * 1024,
      canEditDocuments: true,
      canScanDocuments: true,
      advancedTeamManagement: false,
    }),
    requireFeature: jest.fn().mockResolvedValue(undefined),
  } as unknown as PlanCatalogueService;
  const service = new StorageService(prisma, objects, planCatalogue);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(prisma.storedFileVersion.findMany).mockResolvedValue([]);
    subscriptionFindUnique.mockResolvedValue({
      id: 'subscription-id',
      plan: 'FREE',
      storageUsedBytes: 20n,
      storageReservedBytes: 0n,
    });
    jest.mocked(planCatalogue.getEntitlements).mockResolvedValue({
      staffLimit: 3,
      activeEventLimit: 3,
      storageLimitBytes: 100n,
      maxUploadBytes: 100 * 1024 * 1024,
      canEditDocuments: true,
      canScanDocuments: true,
      advancedTeamManagement: false,
    });
    jest.mocked(planCatalogue.requireFeature).mockResolvedValue(undefined);
    transactionClient.event.findUnique.mockResolvedValue({
      id: 'event-id',
      ownerUserId: 'owner-id',
      folderId: 'event-folder-id',
      status: 'ACTIVE',
      storageCapBytes: 100n,
      storageUsedBytes: 0n,
      storageReservedBytes: 0n,
    });
    transactionClient.event.findFirst.mockResolvedValue({ id: 'event-id' });
    transactionClient.event.updateMany.mockResolvedValue({ count: 1 });
    transactionClient.folder.findFirst.mockResolvedValue(null);
    transactionClient.folder.create.mockResolvedValue({ id: 'created-folder-id' });
    transactionClient.folder.update.mockResolvedValue({
      id: 'folder-id',
      name: 'Reports',
      parentFolderId: 'target-id',
      createdAt: new Date(),
    });
    transactionClient.subscription.findUnique.mockResolvedValue({
      id: 'subscription-id',
      plan: 'FREE',
      storageUsedBytes: 20n,
      storageReservedBytes: 0n,
      storageLimitBytes: 100n,
    });
    transactionClient.subscription.updateMany.mockResolvedValue({ count: 1 });
    transactionClient.ambassadorReferral.findUnique.mockResolvedValue(null);
    transactionClient.ambassadorReferral.updateMany.mockResolvedValue({ count: 1 });
    transactionClient.ambassadorCommission.createMany.mockResolvedValue({ count: 1 });
    transactionClient.vaultAccount.findUnique.mockResolvedValue(null);
    transactionClient.vaultAccount.updateMany.mockResolvedValue({ count: 1 });
    transactionClient.storedFile.create.mockResolvedValue(fileRow);
    transactionClient.storedFile.findFirst.mockResolvedValue(fileRow);
    transactionClient.storedFile.updateMany.mockResolvedValue({ count: 1 });
    transactionClient.storedFile.findUniqueOrThrow.mockResolvedValue({
      id: 'file-id',
      originalName: 'passport.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 12n,
      folderId: null,
      createdAt: fileRow.createdAt,
    });
    transactionClient.storedFile.deleteMany.mockResolvedValue({ count: 1 });
    transactionClient.storedFile.delete.mockResolvedValue(fileRow);
    transactionClient.storedFileVersion.findMany.mockResolvedValue([]);
    transactionClient.storedFileVersion.create.mockResolvedValue({});
    transactionClient.storedFileVersion.delete.mockResolvedValue({});
    transactionClient.storedFileVersion.deleteMany.mockResolvedValue({ count: 0 });
    jest.mocked(prisma.storedFile.findFirst).mockReset();
    jest.mocked(prisma.storedFile.updateMany).mockResolvedValue({ count: 1 });
    storedFileFindMany.mockResolvedValue([]);
    folderFindMany.mockResolvedValue([]);
    jest.mocked(objects.put).mockResolvedValue(undefined);
    jest.mocked(objects.delete).mockResolvedValue(undefined);
  });

  it('searches names across the user personal library and normalizes file metadata', async () => {
    const folder = { id: 'folder-id', name: 'Tax Records', parentFolderId: null, createdAt: new Date() };
    const file = {
      id: 'file-id',
      originalName: 'tax-return.pdf',
      ocrText: null,
      mimeType: 'application/pdf',
      sizeBytes: 120n,
      folderId: 'folder-id',
      createdAt: new Date(),
    };
    folderFindMany.mockResolvedValue([folder]);
    storedFileFindMany.mockResolvedValue([file]);

    await expect(service.search('owner-id', 'tax')).resolves.toEqual({
      query: 'tax',
      folders: [folder],
      files: [{
        id: 'file-id',
        name: 'tax-return.pdf',
        mimeType: 'application/pdf',
        sizeBytes: '120',
        folderId: 'folder-id',
        createdAt: file.createdAt,
        matchedBy: 'name',
      }],
    });
    expect(folderFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'owner-id', workspaceId: null, name: { contains: 'tax', mode: 'insensitive' } },
      take: 50,
    }));
    expect(storedFileFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
        OR: [
          { originalName: { contains: 'tax', mode: 'insensitive' } },
          { ocrText: { contains: 'tax', mode: 'insensitive' } },
        ],
      }),
      take: 50,
    }));
  });

  it('lists only ready, active personal files with no OCR text', async () => {
    storedFileFindMany.mockResolvedValue([{
      id: 'unindexed-file',
      originalName: 'scan.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 120n,
    }]);

    await expect(service.listUnindexed('owner-id')).resolves.toEqual([{
      id: 'unindexed-file',
      name: 'scan.pdf',
      mimeType: 'application/pdf',
      sizeBytes: '120',
    }]);
    expect(storedFileFindMany).toHaveBeenCalledWith({
      where: {
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
        ocrText: null,
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true },
    });
  });

  it('stores OCR text only for an owned, personal, ready, non-deleted file', async () => {
    jest.mocked(prisma.storedFile.updateMany).mockResolvedValueOnce({ count: 1 });

    await expect(service.setOcrText('owner-id', 'file-id', 'Invoice number 123'))
      .resolves.toEqual({ id: 'file-id', characterCount: 18 });

    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'file-id',
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      data: { ocrText: 'Invoice number 123' },
    });
  });

  it('clears prior OCR text after replacing a personal file', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'passport.pdf',
      status: StoredFileStatus.READY,
    } as never);

    await service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('new pdf contents'),
      size: 16,
      originalname: 'passport.pdf',
      mimetype: 'application/pdf',
    }, undefined, fileEtag(fileRow.objectKey));

    expect(transactionClient.storedFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'file-id', objectKey: fileRow.objectKey }),
      data: expect.objectContaining({
        objectKey: expect.any(String),
        ocrText: null,
      }),
    }));
  });

  it('requires a current ETag before replacing a personal file', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'report.docx',
      status: StoredFileStatus.READY,
    } as never);

    await expect(service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('new contents'),
      size: 12,
      originalname: 'report.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })).rejects.toMatchObject({ status: 428 });

    await expect(service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('new contents'),
      size: 12,
      originalname: 'report.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }, undefined, fileEtag('owner-id/stale-key'))).rejects.toMatchObject({ status: 412 });
    expect(objects.putAndHash).not.toHaveBeenCalled();
  });

  it('rejects and cleans up a replacement if the file changes during storage upload', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'report.docx',
      status: StoredFileStatus.READY,
    } as never);
    transactionClient.storedFile.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('new contents'),
      size: 12,
      originalname: 'report.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }, undefined, fileEtag(fileRow.objectKey))).rejects.toMatchObject({ status: 412 });

    expect(transactionClient.storedFileVersion.create).not.toHaveBeenCalled();
    expect(objects.delete).toHaveBeenCalledTimes(1);
  });

  it('retains the previous object and bills only the ten newest revisions', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'report.docx',
      status: StoredFileStatus.READY,
      encrypted: false,
      contentHash: 'a'.repeat(64),
    } as never);
    const versions = Array.from({ length: 10 }, (_, index) => ({
      id: `version-${index}`,
      objectKey: `owner-id/version-${index}`,
      sizeBytes: 1n,
      createdAt: new Date(index),
    }));
    transactionClient.storedFileVersion.findMany.mockResolvedValue(versions as never);

    await service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('new docx contents'),
      size: 17,
      originalname: 'report.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }, undefined, fileEtag(fileRow.objectKey));

    expect(transactionClient.storedFileVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        storedFileId: 'file-id',
        objectKey: fileRow.objectKey,
        sizeBytes: fileRow.sizeBytes,
        createdByUserId: 'owner-id',
      }),
    });
    expect(transactionClient.storedFileVersion.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['version-0'] }, storedFileId: 'file-id' },
    });
    expect(transactionClient.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageUsedBytes: { increment: 16n } },
    }));
    expect(objects.delete).toHaveBeenCalledWith('owner-id/version-0');
    expect(objects.delete).not.toHaveBeenCalledWith(fileRow.objectKey);
  });

  it('does not prune or replace the current file when quota for retained versions is exceeded', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'report.docx',
      status: StoredFileStatus.READY,
      encrypted: false,
    } as never);
    transactionClient.storedFileVersion.findMany.mockResolvedValue(Array.from({ length: 10 }, (_, index) => ({
      id: `version-${index}`,
      objectKey: `owner-id/version-${index}`,
      sizeBytes: 1n,
      createdAt: new Date(index),
    })) as never);
    jest.mocked(planCatalogue.getEntitlements).mockResolvedValue({
      staffLimit: 3,
      activeEventLimit: 3,
      storageLimitBytes: 30n,
      maxUploadBytes: 100 * 1024 * 1024,
      canEditDocuments: true,
      canScanDocuments: true,
      advancedTeamManagement: false,
    });

    await expect(service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('new docx contents'),
      size: 17,
      originalname: 'report.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }, undefined, fileEtag(fileRow.objectKey))).rejects.toThrow('Storage limit reached');

    expect(transactionClient.storedFileVersion.create).not.toHaveBeenCalled();
    expect(transactionClient.storedFile.updateMany).not.toHaveBeenCalled();
    expect(objects.delete).not.toHaveBeenCalledWith(fileRow.objectKey);
    expect(objects.delete).toHaveBeenCalledTimes(1); // only the failed new object is cleaned up
  });

  it('restores a prior personal revision by swapping object references without changing total quota', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'report.docx',
      status: StoredFileStatus.READY,
      encrypted: false,
      initialContentDraft: false,
    } as never);
    transactionClient.storedFileVersion.findFirst.mockResolvedValue({
      id: 'version-id',
      storedFileId: 'file-id',
      objectKey: 'owner-id/old-version',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 10n,
      contentHash: 'b'.repeat(64),
      createdByUserId: 'owner-id',
      createdAt: new Date(),
    });

    await expect(service.restoreVersion('owner-id', 'file-id', 'version-id'))
      .resolves.toMatchObject({ id: 'file-id', sizeBytes: '10' });

    expect(transactionClient.storedFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ objectKey: 'owner-id/old-version', sizeBytes: 10n }),
    }));
    expect(transactionClient.storedFileVersion.delete).toHaveBeenCalledWith({ where: { id: 'version-id' } });
    expect(transactionClient.storedFileVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ objectKey: fileRow.objectKey, sizeBytes: fileRow.sizeBytes }),
    });
    expect(transactionClient.subscription.updateMany).not.toHaveBeenCalled();
  });

  it('serves owned file-version content with unsafe types forced out of inline preview', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'report.html',
      status: StoredFileStatus.READY,
      encrypted: false,
    } as never);
    jest.mocked(prisma.storedFileVersion.findFirst).mockResolvedValue({
      objectKey: 'owner-id/version-key',
      mimeType: 'text/html',
      sizeBytes: 15n,
    } as never);
    jest.mocked(objects.get).mockResolvedValue({ body: Readable.from(['<html></html>']) } as never);

    const result = await service.getFileVersionContent('owner-id', 'file-id', 'version-id');

    expect(result).toMatchObject({
      name: 'report.html',
      mimeType: 'text/html',
      sizeBytes: '15',
      inline: false,
    });
    expect(prisma.storedFileVersion.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'version-id', storedFileId: 'file-id' },
    }));
    expect(objects.get).toHaveBeenCalledWith('owner-id/version-key');
  });

  it('allows one initial document save without granting later edit access', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'draft.docx',
      status: StoredFileStatus.READY,
      initialContentDraft: true,
    } as never);
    jest.mocked(planCatalogue.requireFeature).mockRejectedValue(new Error('Document editing is not included'));

    await service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('first document content'),
      size: 22,
      originalname: 'draft.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }, undefined, fileEtag(fileRow.objectKey));

    expect(planCatalogue.requireFeature).not.toHaveBeenCalled();
    expect(transactionClient.storedFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ initialContentDraft: true }),
      data: expect.objectContaining({ initialContentDraft: false }),
    }));

    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue({
      ...fileRow,
      originalName: 'draft.docx',
      status: StoredFileStatus.READY,
      initialContentDraft: false,
    } as never);
    await expect(service.replaceContent('owner-id', 'file-id', {
      buffer: Buffer.from('later edit'),
      size: 10,
      originalname: 'draft.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }, undefined, fileEtag(fileRow.objectKey))).rejects.toThrow('Document editing is not included');
  });

  it('does not disclose files that are not owned, personal, ready, and active', async () => {
    jest.mocked(prisma.storedFile.updateMany).mockResolvedValueOnce({ count: 0 });

    await expect(service.setOcrText('another-user', 'file-id', 'private text'))
      .rejects.toThrow('File not found');
    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'another-user',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      }),
    }));
  });

  it('returns a content match marker without returning the OCR text', async () => {
    const secretOcr = 'OCR text with private invoice number 123456';
    storedFileFindMany.mockResolvedValue([{
      id: 'content-file',
      originalName: 'scan.pdf',
      ocrText: secretOcr,
      mimeType: 'application/pdf',
      sizeBytes: 120n,
      folderId: null,
      createdAt: new Date(),
    }]);

    const result = await service.search('owner-id', 'invoice number');

    expect(result.files).toEqual([expect.objectContaining({ name: 'scan.pdf', matchedBy: 'content' })]);
    expect(JSON.stringify(result)).not.toContain(secretOcr);
    expect(JSON.stringify(result)).not.toContain('private invoice number');
  });

  it('moves a folder to a validated parent', async () => {
    transactionClient.folder.findFirst
      .mockResolvedValueOnce({ id: 'folder-id' })
      .mockResolvedValueOnce({ id: 'target-id', parentFolderId: null });

    await service.moveFolder('owner-id', 'folder-id', 'target-id');

    expect(transactionClient.folder.update).toHaveBeenCalledWith({
      where: { id: 'folder-id', workspaceId: null },
      data: { parentFolderId: 'target-id' },
      select: { id: true, name: true, parentFolderId: true, createdAt: true, isFavorite: true },
    });
  });

  it('rejects moving a folder into one of its descendants', async () => {
    transactionClient.folder.findFirst
      .mockResolvedValueOnce({ id: 'folder-id' })
      .mockResolvedValueOnce({ id: 'child-id', parentFolderId: 'folder-id' });

    await expect(service.moveFolder('owner-id', 'folder-id', 'child-id')).rejects.toThrow(
      'A folder cannot be moved into itself or one of its subfolders',
    );
    expect(transactionClient.folder.update).not.toHaveBeenCalled();
  });

  it('reserves quota atomically before writing the object and returns metadata only', async () => {
    const body = Buffer.alloc(12);
    const result = await service.upload('owner-id', {
      buffer: body,
      originalname: '../passport.pdf',
      mimetype: 'application/pdf',
      size: 12,
    });

    expect(transactionClient.subscription.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: 'subscription-id',
        storageUsedBytes: 20n,
        storageReservedBytes: 0n,
      },
      data: { storageReservedBytes: { increment: 12n } },
    });
    expect(objects.putAndHash).toHaveBeenCalledWith(fileRow.objectKey, body, 'application/pdf');
    const finalizedData = jest.mocked(transactionClient.storedFile.updateMany).mock.calls
      .find(([args]) => 'contentHash' in args.data)?.[0].data;
    expect(finalizedData?.category).toBe(FileCategory.PERSONAL);
    expect(finalizedData?.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result).toEqual(expect.objectContaining({ id: 'file-id', name: 'passport.pdf', sizeBytes: '12' }));
    expect(result).not.toHaveProperty('objectKey');
  });

  it('links a scan artifact to an active personal source file', async () => {
    transactionClient.storedFile.findFirst.mockResolvedValueOnce({
      id: 'source-scan-id',
      status: StoredFileStatus.READY,
      deletedAt: null,
    } as never);

    await service.uploadScan('owner-id', {
      buffer: Buffer.from('scan artifact'),
      originalname: 'scan.pdf',
      mimetype: 'application/pdf',
      size: 13,
    }, undefined, 'source-scan-id');

    expect(transactionClient.storedFile.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'source-scan-id',
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(transactionClient.storedFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ scanSourceFileId: 'source-scan-id' }),
    }));
  });

  it.each([
    ['another owner', null],
    ['not ready', null],
    ['deleted', null],
  ])('rejects a personal scan source that is %s', async (_reason, source) => {
    transactionClient.storedFile.findFirst.mockResolvedValueOnce(source as never);

    await expect(service.uploadScan('owner-id', {
      buffer: Buffer.from('scan artifact'),
      originalname: 'scan.pdf',
      mimetype: 'application/pdf',
      size: 13,
    }, undefined, 'source-scan-id')).rejects.toThrow('Source scan file not found');

    expect(transactionClient.subscription.updateMany).not.toHaveBeenCalled();
    expect(objects.putAndHash).not.toHaveBeenCalled();
  });

  it('stores encrypted uploads with opaque metadata and no plaintext name, MIME type, or content hash', async () => {
    transactionClient.vaultAccount.findUnique
      .mockResolvedValueOnce({ status: 'COMPLETE' })
      .mockResolvedValueOnce({ status: 'COMPLETE' });
    const body = Buffer.from('not interpreted by the API');
    const encryptedMetadata = {
      encryptedMetadata: 'client-ciphertext',
      encryptionNonce: 'client-nonce',
      encryptedFileKeyEnvelope: 'client-key-envelope',
      keyVersion: 1,
    };
    await service.upload('owner-id', {
      buffer: body,
      originalname: 'private-medical-record.pdf',
      mimetype: 'application/pdf',
      size: body.length,
    }, undefined, undefined, undefined, undefined, false, encryptedMetadata);

    expect(objects.put).toHaveBeenCalledWith(fileRow.objectKey, body, 'application/octet-stream');
    expect(objects.putAndHash).not.toHaveBeenCalled();
    const finalizedData = jest.mocked(transactionClient.storedFile.updateMany).mock.calls
      .find(([args]) => 'encryptedMetadata' in args.data)?.[0].data;
    expect(finalizedData).toEqual(expect.objectContaining({
      originalName: 'encrypted file',
      mimeType: 'application/octet-stream',
      contentHash: null,
      ocrText: null,
      category: FileCategory.OTHER,
      tags: [],
      encrypted: true,
      encryptedMetadata: 'client-ciphertext',
      encryptionNonce: 'client-nonce',
      encryptedFileKeyEnvelope: 'client-key-envelope',
      vaultMetadataVersion: 1,
    }));
  });

  it('creates a single activation commission only after a successful upload is finalized', async () => {
    transactionClient.ambassadorReferral.findUnique.mockResolvedValue({
      id: 'referral-id',
      ambassadorId: 'ambassador-id',
      referredUserId: 'owner-id',
      activationRewardNaira: 2500n,
      activatedAt: null,
    });
    transactionClient.ambassadorReferral.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const upload = {
      buffer: Buffer.alloc(12),
      originalname: 'first-upload.pdf',
      mimetype: 'application/pdf',
      size: 12,
    };
    await service.upload('owner-id', upload);
    await service.upload('owner-id', upload);

    expect(transactionClient.ambassadorCommission.createMany).toHaveBeenCalledTimes(1);
    expect(transactionClient.ambassadorCommission.createMany).toHaveBeenCalledWith({
      data: [{
        ambassadorId: 'ambassador-id',
        referralId: 'referral-id',
        referredUserId: 'owner-id',
        type: 'ACTIVATION',
        amountNaira: 2500n,
        status: 'PENDING',
      }],
      skipDuplicates: true,
    });
  });

  it('does not activate a referral when object storage rejects an upload', async () => {
    jest.mocked(objects.putAndHash).mockRejectedValueOnce(new Error('storage unavailable'));

    await expect(service.upload('owner-id', {
      buffer: Buffer.alloc(12),
      originalname: 'failed-upload.pdf',
      mimetype: 'application/pdf',
      size: 12,
    })).rejects.toThrow('File storage is temporarily unavailable');

    expect(transactionClient.ambassadorReferral.findUnique).not.toHaveBeenCalled();
    expect(transactionClient.ambassadorCommission.createMany).not.toHaveBeenCalled();
  });

  it('marks editor-created documents as eligible for one initial content save', async () => {
    const body = Buffer.from('blank docx');
    await service.upload('owner-id', {
      buffer: body,
      originalname: 'draft.docx',
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: body.length,
    }, undefined, undefined, undefined, undefined, true);

    expect(transactionClient.storedFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ initialContentDraft: true }),
    }));
    expect(transactionClient.storedFile.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ initialContentDraft: true }),
    }));
  });

  it('creates nested owner folders from a validated relative path in the storage reservation', async () => {
    transactionClient.folder.create
      .mockResolvedValueOnce({ id: 'trip-folder-id' })
      .mockResolvedValueOnce({ id: 'day-folder-id' });

    await service.upload('owner-id', {
      buffer: Buffer.alloc(12),
      originalname: 'photo.jpg',
      mimetype: 'image/jpeg',
      size: 12,
    }, undefined, undefined, undefined, 'Trip 2026/Day 1/photo.jpg');

    expect(transactionClient.folder.create).toHaveBeenNthCalledWith(1, {
      data: { userId: 'owner-id', workspaceId: null, parentFolderId: null, name: 'Trip 2026' },
      select: { id: true },
    });
    expect(transactionClient.folder.create).toHaveBeenNthCalledWith(2, {
      data: { userId: 'owner-id', workspaceId: null, parentFolderId: 'trip-folder-id', name: 'Day 1' },
      select: { id: true },
    });
    expect(transactionClient.storedFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ folderId: 'day-folder-id' }),
    }));
  });

  it('hashes and streams disk-backed uploads without requiring a memory buffer', async () => {
    const body = Buffer.alloc(12, 1);
    const temporaryPath = path.join(os.tmpdir(), `imara-upload-test-${randomUUID()}`);
    await writeFile(temporaryPath, body);
    try {
      await service.upload('owner-id', {
        path: temporaryPath,
        originalname: 'disk-upload.pdf',
        mimetype: 'application/pdf',
        size: body.length,
      });

      expect(objects.putAndHash).toHaveBeenCalledWith(
        fileRow.objectKey,
        expect.objectContaining({ path: temporaryPath, size: body.length }),
        'application/pdf',
      );
      const finalizedData = jest.mocked(transactionClient.storedFile.updateMany).mock.calls
        .find(([args]) => 'contentHash' in args.data)?.[0].data;
      expect(finalizedData?.contentHash).toBe(createHash('sha256').update(body).digest('hex'));
    } finally {
      await rm(temporaryPath, { force: true });
    }
  });

  it('rejects uploads above the uploader plan limit before storage or quota reservation', async () => {
    await expect(service.upload('owner-id', {
      path: '/tmp/not-opened-because-plan-is-too-small',
      originalname: 'oversized.pdf',
      mimetype: 'application/pdf',
      size: 100 * 1024 * 1024 + 1,
    })).rejects.toBeInstanceOf(PayloadTooLargeException);

    expect(objects.assertConfigured).not.toHaveBeenCalled();
    expect(transactionClient.subscription.updateMany).not.toHaveBeenCalled();
    expect(objects.put).not.toHaveBeenCalled();
  });

  it('rejects uploads that exceed remaining quota before contacting object storage', async () => {
    jest.mocked(planCatalogue.getEntitlements).mockResolvedValue({
      staffLimit: 3,
      activeEventLimit: 3,
      storageLimitBytes: 95n,
      maxUploadBytes: 100 * 1024 * 1024,
      canEditDocuments: true,
      canScanDocuments: true,
      advancedTeamManagement: false,
    });
    transactionClient.subscription.findUnique.mockResolvedValue({
      id: 'subscription-id',
      plan: 'FREE',
      storageUsedBytes: 90n,
      storageReservedBytes: 0n,
      // The persisted catalogue value, not this legacy subscription snapshot,
      // is authoritative for the current quota.
      storageLimitBytes: 100n,
    });

    await expect(service.upload('owner-id', {
      buffer: Buffer.alloc(12),
      originalname: 'large.pdf',
      mimetype: 'application/pdf',
      size: 12,
    })).rejects.toBeInstanceOf(PayloadTooLargeException);

    expect(objects.put).not.toHaveBeenCalled();
    expect(transactionClient.subscription.updateMany).not.toHaveBeenCalled();
  });

  it('reserves event and account storage before uploading event media', async () => {
    const body = Buffer.alloc(12);
    await service.uploadEvent('event-id', {
      buffer: body,
      originalname: 'photo.png',
      mimetype: 'image/png',
      size: body.length,
    });

    expect(transactionClient.event.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'event-id', status: 'ACTIVE', storageUsedBytes: 0n, storageReservedBytes: 0n }),
      data: { storageReservedBytes: { increment: 12n } },
    }));
    expect(transactionClient.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageReservedBytes: { increment: 12n } },
    }));
    expect(objects.put).toHaveBeenCalledWith(fileRow.objectKey, body, 'image/png');
  });

  it('rejects event uploads that exceed the event cap', async () => {
    transactionClient.event.findUnique.mockResolvedValue({
      id: 'event-id',
      ownerUserId: 'owner-id',
      folderId: 'event-folder-id',
      status: 'ACTIVE',
      storageCapBytes: 100n,
      storageUsedBytes: 95n,
      storageReservedBytes: 0n,
    });
    await expect(service.uploadEvent('event-id', {
      buffer: Buffer.alloc(12),
      originalname: 'photo.png',
      mimetype: 'image/png',
      size: 12,
    })).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(objects.put).not.toHaveBeenCalled();
  });

  it('moves an active file to the recycle bin without releasing its quota', async () => {
    await service.deleteFile('owner-id', 'file-id');

    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'file-id',
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      data: { deletedAt: expect.any(Date) },
    });
    expect(objects.delete).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('updates favourite state only for an active personal file', async () => {
    await expect(service.setFavorite('owner-id', 'file-id', true)).resolves.toEqual({
      id: 'file-id',
      isFavorite: true,
    });

    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'file-id',
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      data: { isFavorite: true },
    });
  });

  it('renames only an active owned personal file and normalizes to a safe leaf name', async () => {
    const activeFile = { ...fileRow, status: StoredFileStatus.READY, originalName: 'old.pdf' };
    jest.mocked(prisma.storedFile.findFirst)
      .mockResolvedValueOnce(activeFile)
      .mockResolvedValueOnce(null);

    await expect(service.renameFile('owner-id', 'file-id', '../reports/ report\u0000.pdf '))
      .resolves.toEqual({ id: 'file-id', name: 'report.pdf' });

    expect(prisma.storedFile.findFirst).toHaveBeenNthCalledWith(1, {
      where: {
        id: 'file-id',
        userId: 'owner-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      select: { id: true, folderId: true },
    });
    expect(prisma.storedFile.findFirst).toHaveBeenNthCalledWith(2, {
      where: {
        userId: 'owner-id',
        workspaceId: null,
        eventId: null,
        folderId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
        originalName: 'report.pdf',
        id: { not: 'file-id' },
      },
      select: { id: true },
    });
    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'file-id',
        userId: 'owner-id',
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
      },
      data: { originalName: 'report.pdf' },
    });
  });

  it('rejects a rename that conflicts with another active file in the same folder', async () => {
    jest.mocked(prisma.storedFile.findFirst)
      .mockResolvedValueOnce({ ...fileRow, status: StoredFileStatus.READY })
      .mockResolvedValueOnce({ id: 'other-file-id' } as never);

    await expect(service.renameFile('owner-id', 'file-id', 'report.pdf'))
      .rejects.toThrow('A file with that name already exists here');
    expect(prisma.storedFile.updateMany).not.toHaveBeenCalled();
  });

  it('does not rename another user’s, workspace, trashed, or inactive file', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValueOnce(null);

    await expect(service.renameFile('owner-id', 'file-id', 'report.pdf'))
      .rejects.toThrow('File not found');
    expect(prisma.storedFile.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.storedFile.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a rename whose normalized leaf is empty or a traversal segment', async () => {
    await expect(service.renameFile('owner-id', 'file-id', '../')).rejects.toThrow('File name');
    await expect(service.renameFile('owner-id', 'file-id', '..')).rejects.toThrow('File name');
    expect(prisma.storedFile.findFirst).not.toHaveBeenCalled();
  });

  it('updates favourite state only for an owned personal folder', async () => {
    await expect(service.setFolderFavorite('owner-id', 'folder-id', true)).resolves.toEqual({
      id: 'folder-id',
      isFavorite: true,
    });

    expect(prisma.folder.updateMany).toHaveBeenCalledWith({
      where: { id: 'folder-id', userId: 'owner-id', workspaceId: null },
      data: { isFavorite: true },
    });
  });

  it('updates categories and normalized tags only for an owned file', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue(fileRow);
    jest.mocked(prisma.storedFile.update).mockResolvedValue({
      ...fileRow,
      category: FileCategory.FINANCE,
      tags: ['tax', 'receipt'],
    });

    await expect(service.updateOrganization('owner-id', 'file-id', {
      category: FileCategory.FINANCE,
      tags: [' tax ', 'receipt'],
    })).resolves.toEqual(expect.objectContaining({ id: 'file-id', category: FileCategory.FINANCE, tags: ['tax', 'receipt'] }));

    expect(prisma.storedFile.update).toHaveBeenCalledWith({
      where: { id: 'file-id' },
      data: { category: FileCategory.FINANCE, tags: ['tax', 'receipt'] },
      select: { id: true, category: true, tags: true },
    });
  });

  it('rejects duplicate tags that differ only by letter case', async () => {
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue(fileRow);
    await expect(service.updateOrganization('owner-id', 'file-id', {
      tags: ['Tax', 'tax'],
    })).rejects.toThrow('Tags must be unique');
    expect(prisma.storedFile.update).not.toHaveBeenCalled();
  });

  it('releases reserved rather than used quota when permanently removing a pending reservation', async () => {
    const deletingRow = { ...fileRow, status: StoredFileStatus.DELETING, quotaReserved: true };
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue(deletingRow);
    transactionClient.storedFile.findFirst.mockResolvedValue(deletingRow);

    await service.permanentlyDeleteFile('owner-id', 'file-id');

    expect(transactionClient.subscription.updateMany).toHaveBeenCalledWith({
      where: { userId: 'owner-id', storageReservedBytes: { gte: 12n } },
      data: { storageReservedBytes: { decrement: 12n } },
    });
  });

  it('batches version reads for stale reservations after claiming each file', async () => {
    const staleFiles = [
      { ...fileRow, id: 'stale-1', objectKey: 'owner-id/stale-1', createdAt: new Date(0) },
      { ...fileRow, id: 'stale-2', objectKey: 'owner-id/stale-2', createdAt: new Date(0) },
    ];
    storedFileFindMany.mockResolvedValue(staleFiles);
    jest.mocked(prisma.storedFile.updateMany).mockResolvedValue({ count: 1 });
    jest.mocked(prisma.storedFileVersion.findMany).mockResolvedValue([
      { storedFileId: 'stale-1', objectKey: 'owner-id/stale-1-version', sizeBytes: 3n },
      { storedFileId: 'stale-2', objectKey: 'owner-id/stale-2-version', sizeBytes: 4n },
    ] as never);

    await (service as any).cleanExpiredReservations('owner-id');

    expect(prisma.storedFile.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.storedFileVersion.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.storedFileVersion.findMany).toHaveBeenCalledWith({
      where: { storedFileId: { in: ['stale-1', 'stale-2'] } },
      select: { storedFileId: true, objectKey: true, sizeBytes: true },
    });
    expect(objects.delete).toHaveBeenCalledWith('owner-id/stale-1-version');
    expect(objects.delete).toHaveBeenCalledWith('owner-id/stale-2-version');
  });

  it('uses the event deletion file row without an extra ownership read', async () => {
    const eventFile = {
      ...fileRow,
      eventId: 'event-id',
      status: StoredFileStatus.READY,
      quotaReserved: false,
    };
    const deletingRow = { ...eventFile, status: StoredFileStatus.DELETING };
    transactionClient.storedFile.findFirst.mockResolvedValue(deletingRow);

    await service.permanentlyDeleteEventFile('owner-id', eventFile.id, eventFile, [
      { objectKey: 'owner-id/version', sizeBytes: 2n },
    ]);

    expect(prisma.storedFile.findFirst).not.toHaveBeenCalled();
    expect(prisma.storedFileVersion.findMany).not.toHaveBeenCalled();
    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        id: eventFile.id,
        userId: 'owner-id',
        eventId: eventFile.eventId,
        status: StoredFileStatus.READY,
      },
      data: { status: StoredFileStatus.DELETING },
    });
  });

  it('permanently deletes a trashed file and releases used storage', async () => {
    const trashedRow = { ...fileRow, status: StoredFileStatus.READY, quotaReserved: false, deletedAt: new Date() };
    const deletingRow = { ...trashedRow, status: StoredFileStatus.DELETING };
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue(trashedRow);
    transactionClient.storedFile.findFirst.mockResolvedValue(deletingRow);

    await service.permanentlyDeleteFile('owner-id', 'file-id');

    expect(objects.delete).toHaveBeenCalledWith(fileRow.objectKey);
    expect(transactionClient.subscription.updateMany).toHaveBeenCalledWith({
      where: { userId: 'owner-id', storageUsedBytes: { gte: 12n } },
      data: { storageUsedBytes: { decrement: 12n } },
    });
    expect(transactionClient.storedFile.delete).toHaveBeenCalledWith({ where: { id: 'file-id' } });
  });

  it('keeps a removed object queued for recovery when database finalization fails', async () => {
    const readyRow = { ...fileRow, status: StoredFileStatus.READY, quotaReserved: false, deletedAt: new Date() };
    const deletingRow = { ...readyRow, status: StoredFileStatus.DELETING };
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue(readyRow);
    transactionClient.storedFile.findFirst.mockResolvedValue(deletingRow);
    transactionClient.subscription.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.permanentlyDeleteFile('owner-id', 'file-id')).rejects.toThrow(
      'File deletion is pending; please retry shortly.',
    );

    expect(objects.delete).toHaveBeenCalledWith(fileRow.objectKey);
    expect(prisma.storedFile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-id', userId: 'owner-id', workspaceId: null, deletedAt: { not: null }, status: StoredFileStatus.READY },
      data: { status: StoredFileStatus.DELETING },
    });
  });

  it('restores a ready file when the object-store deletion fails', async () => {
    const readyRow = { ...fileRow, status: StoredFileStatus.READY, quotaReserved: false, deletedAt: new Date() };
    jest.mocked(prisma.storedFile.findFirst).mockResolvedValue(readyRow);
    jest.mocked(objects.delete).mockRejectedValue(new Error('provider unavailable'));

    await expect(service.permanentlyDeleteFile('owner-id', 'file-id')).rejects.toThrow(
      'File storage is temporarily unavailable.',
    );

    expect(prisma.storedFile.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'file-id', userId: 'owner-id', workspaceId: null, status: StoredFileStatus.DELETING },
      data: { status: StoredFileStatus.READY },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('restores a file from the recycle bin without changing its storage usage', async () => {
    await service.restoreFile('owner-id', 'file-id');

    expect(prisma.storedFile.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'file-id',
        userId: 'owner-id',
        workspaceId: null,
        status: StoredFileStatus.READY,
        deletedAt: { not: null },
      },
      data: { deletedAt: null },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('deletes an empty folder while leaving trashed files in the recycle bin', async () => {
    transactionClient.folder.findFirst.mockResolvedValue({ id: 'folder-id' });
    transactionClient.folder.count.mockResolvedValue(0);
    transactionClient.storedFile.count.mockResolvedValue(0);

    await expect(service.deleteFolder('owner-id', 'folder-id')).resolves.toBeUndefined();

    expect(transactionClient.storedFile.count).toHaveBeenCalledWith({
      where: { folderId: 'folder-id', workspaceId: null, deletedAt: null },
    });
    expect(transactionClient.folder.delete).toHaveBeenCalledWith({ where: { id: 'folder-id' } });
  });

  it('requires active files and subfolders to be removed before deleting a folder', async () => {
    transactionClient.folder.findFirst.mockResolvedValue({ id: 'folder-id' });
    transactionClient.folder.count.mockResolvedValue(1);
    transactionClient.storedFile.count.mockResolvedValue(0);

    await expect(service.deleteFolder('owner-id', 'folder-id')).rejects.toThrow(
      'Move or remove the folder contents before deleting this folder',
    );

    expect(transactionClient.folder.delete).not.toHaveBeenCalled();
  });
});
