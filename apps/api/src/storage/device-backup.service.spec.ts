jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    GoneException: MockHttpException,
    Logger: class {
      warn() {}
      error() {}
    },
    NotFoundException: MockHttpException,
    PayloadTooLargeException: MockHttpException,
  };
});

import { BadRequestException } from '@nestjs/common';
import { DeviceBackupUploadStatus, Prisma, StoredFileStatus } from '@prisma/client';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { DeviceBackupService } from './device-backup.service';

describe('DeviceBackupService', () => {
  const userId = 'c2f45610-1330-487e-95b3-49b90921fef4';
  const sessionId = '900096c6-81b2-4c7f-9f4f-6251084d3e0b';
  const bytes = Buffer.from('backup');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const session = {
    id: sessionId,
    userId,
    idempotencyKey: 'backup-2026-01',
    originalName: 'archive.bin',
    mimeType: 'application/octet-stream',
    sizeBytes: BigInt(bytes.length),
    sha256,
    partSizeBytes: 8 * 1024 * 1024,
    objectKey: `${userId}/device-backup/${sessionId}/file`,
    status: DeviceBackupUploadStatus.OPEN,
    storedFileId: null,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  type SessionRecord = Omit<typeof session, 'status' | 'storedFileId' | 'idempotencyKey'> & {
    idempotencyKey: string | null;
    status: DeviceBackupUploadStatus;
    storedFileId: string | null;
  };
  const file = {
    id: 'cab3d3f0-8427-4e8d-81ab-62680e88ec53',
    originalName: 'archive.bin',
    mimeType: 'application/octet-stream',
    sizeBytes: BigInt(bytes.length),
    folderId: null,
    createdAt: new Date(),
    initialContentDraft: false,
  };

  let state: SessionRecord;
  const partRecords: Array<{
    sessionId: string;
    partNumber: number;
    objectKey: string;
    sizeBytes: bigint;
    contentHash: string;
  }> = [];
  const artifactRecords: Array<{ sessionId: string; objectKey: string }> = [];
  let completed = false;

  const sessionFindFirst = jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
    if ('idempotencyKey' in where) return state.idempotencyKey === where.idempotencyKey ? state : null;
    if (where.id !== state.id || where.userId !== userId) return null;
    if (typeof where.status === 'string' && state.status !== where.status) return null;
    return state;
  });
  const sessionUpdateMany = jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    if (where.id !== state.id || where.userId !== userId) return { count: 0 };
    if ('idempotencyKey' in where && where.idempotencyKey !== state.idempotencyKey) return { count: 0 };
    if (typeof where.status === 'string' && state.status !== where.status) return { count: 0 };
    if (
      where.status && typeof where.status === 'object' && 'in' in where.status
      && !(where.status as { in: string[] }).in.includes(state.status)
    ) return { count: 0 };
    if (
      where.expiresAt && typeof where.expiresAt === 'object'
      && 'lte' in where.expiresAt
      && state.expiresAt > (where.expiresAt as { lte: Date }).lte
    ) return { count: 0 };
    state = { ...state, ...data } as SessionRecord;
    return { count: 1 };
  });
  const partUpsert = jest.fn(async ({ where, create, update }: {
    where: { sessionId_partNumber: { sessionId: string; partNumber: number } };
    create: typeof partRecords[number];
    update: Partial<typeof partRecords[number]>;
  }) => {
    const index = partRecords.findIndex((part) => part.sessionId === where.sessionId_partNumber.sessionId
      && part.partNumber === where.sessionId_partNumber.partNumber);
    if (index >= 0) partRecords[index] = { ...partRecords[index], ...update };
    else partRecords.push(create);
    return partRecords[index >= 0 ? index : partRecords.length - 1];
  });

  const tx = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'subscription-id',
        plan: 'FREE',
        storageUsedBytes: 10n,
        storageReservedBytes: 0n,
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    deviceBackupUploadSession: {
      create: jest.fn(async ({ data }: { data: typeof session }) => {
        state = { ...data, status: DeviceBackupUploadStatus.OPEN, storedFileId: null };
        return state;
      }),
      findFirst: sessionFindFirst,
      updateMany: sessionUpdateMany,
    },
    deviceBackupUploadPart: {
      findUnique: jest.fn(async () => partRecords[0] ?? null),
      upsert: partUpsert,
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => (
        where.sessionId ? partRecords : []
      )),
      deleteMany: jest.fn(async () => {
        partRecords.splice(0, partRecords.length);
        return { count: 1 };
      }),
    },
    deviceBackupUploadArtifact: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    storedFile: {
      create: jest.fn(async () => {
        completed = true;
        return file;
      }),
    },
  };
  let transactionTail = Promise.resolve();
  const runTransaction = async (callback: (client: typeof tx) => unknown) => {
    const previous = transactionTail;
    let release!: () => void;
    transactionTail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await callback(tx);
    } finally {
      release();
    }
  };
  const prisma = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'subscription-id',
        plan: 'FREE',
        storageUsedBytes: 10n,
        storageReservedBytes: 0n,
      }),
    },
    storedFile: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    deviceBackupUploadSession: {
      findFirst: sessionFindFirst,
      updateMany: sessionUpdateMany,
      findMany: jest.fn().mockResolvedValue([]),
    },
    deviceBackupUploadPart: {
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => (
        where.sessionId ? [...partRecords] : []
      )),
      deleteMany: jest.fn(async () => {
        partRecords.splice(0, partRecords.length);
        return { count: 1 };
      }),
    },
    deviceBackupUploadArtifact: {
      create: jest.fn(async ({ data }: { data: { sessionId: string; objectKey: string } }) => {
        if (artifactRecords.some((artifact) => artifact.objectKey === data.objectKey)) {
          throw new Error('Unique constraint failed on objectKey');
        }
        artifactRecords.push(data);
        return data;
      }),
      upsert: jest.fn(async ({ where, create }: {
        where: { objectKey: string };
        create: { sessionId: string; objectKey: string };
      }) => {
        const existing = artifactRecords.find((artifact) => artifact.objectKey === where.objectKey);
        if (existing) return existing;
        artifactRecords.push(create);
        return create;
      }),
      findMany: jest.fn(async ({ where }: { where: { sessionId: string } }) => (
        artifactRecords.filter((artifact) => artifact.sessionId === where.sessionId)
      )),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(runTransaction),
  };
  const objects = {
    put: jest.fn().mockResolvedValue(undefined),
    putAndHash: jest.fn(async (_key: string, value: { path: string }) => {
      const contents = await readFile(value.path);
      return createHash('sha256').update(contents).digest('hex');
    }),
    get: jest.fn(async () => ({ body: Readable.from([bytes]) })),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const plans = {
    currentPlan: jest.fn().mockResolvedValue('FREE'),
    getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 100n }),
  };
  const service = new DeviceBackupService(prisma as never, objects as never, plans as never);

  beforeEach(() => {
    state = { ...session };
    partRecords.splice(0, partRecords.length);
    artifactRecords.splice(0, artifactRecords.length);
    completed = false;
    transactionTail = Promise.resolve();
    jest.clearAllMocks();
    prisma.deviceBackupUploadSession.findMany.mockResolvedValue([]);
    prisma.storedFile.findFirst.mockResolvedValue(null);
    tx.subscription.findUnique.mockResolvedValue({
      id: 'subscription-id',
      plan: 'FREE',
      storageUsedBytes: 10n,
      storageReservedBytes: 0n,
    });
    tx.subscription.updateMany.mockResolvedValue({ count: 1 });
    tx.storedFile.create.mockImplementation(async () => {
      completed = true;
      return file;
    });
    objects.get.mockResolvedValue({ body: Readable.from([bytes]) });
    objects.put.mockResolvedValue(undefined);
    objects.delete.mockResolvedValue(undefined);
    objects.putAndHash.mockImplementation(async (_key: string, value: { path: string }) => {
      const contents = await readFile(value.path);
      return createHash('sha256').update(contents).digest('hex');
    });
  });

  it('checks the hash only among active personal-library files', async () => {
    await expect(service.checkHash(userId, sha256)).resolves.toEqual({ exists: false });
    expect(prisma.storedFile.findFirst).toHaveBeenCalledWith({
      where: {
        userId,
        workspaceId: null,
        eventId: null,
        status: StoredFileStatus.READY,
        deletedAt: null,
        contentHash: sha256,
      },
      select: { id: true },
    });
    prisma.storedFile.findFirst.mockResolvedValueOnce({ id: file.id });
    await expect(service.checkHash(userId, sha256)).resolves.toEqual({ exists: true });
  });

  it('does not expose another account upload session', async () => {
    await expect(service.getUpload('another-user', sessionId)).rejects.toThrow('Upload session not found');
  });

  it('keeps a resumable session open when completion is missing parts', async () => {
    await expect(service.completeUpload(userId, sessionId)).rejects.toThrow('One or more upload parts are missing');
    expect(state.status).toBe(DeviceBackupUploadStatus.OPEN);
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    expect(objects.putAndHash).not.toHaveBeenCalled();
  });

  it('reopens finalization when a recorded part has an invalid size', async () => {
    partRecords.push({
      sessionId,
      partNumber: 0,
      objectKey: `${userId}/part-0`,
      sizeBytes: BigInt(bytes.length + 1),
      contentHash: sha256,
    });

    await expect(service.completeUpload(userId, sessionId)).rejects.toThrow('Upload part 0 has an invalid size');

    expect(state.status).toBe(DeviceBackupUploadStatus.OPEN);
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
    expect(objects.putAndHash).not.toHaveBeenCalled();
  });

  it('keeps transient object-store failures retryable and completes on retry', async () => {
    state = { ...session, status: DeviceBackupUploadStatus.FINALIZING };
    partRecords.push({
      sessionId,
      partNumber: 0,
      objectKey: `${userId}/part-0`,
      sizeBytes: BigInt(bytes.length),
      contentHash: sha256,
    });
    objects.get.mockRejectedValueOnce(new Error('temporary object-store error'));

    await expect(service.completeUpload(userId, sessionId)).rejects.toThrow('temporary object-store error');
    expect(state.status).toBe(DeviceBackupUploadStatus.FINALIZING);

    await expect(service.completeUpload(userId, sessionId)).resolves.toMatchObject({
      id: file.id,
      sizeBytes: String(bytes.length),
    });
    expect(state.status).toBe(DeviceBackupUploadStatus.COMPLETED);
  });

  it('returns the original session for a matching idempotency key', async () => {
    const response = await service.createUpload(userId, {
      name: session.originalName,
      mimeType: session.mimeType,
      sizeBytes: bytes.length,
      sha256,
      idempotencyKey: session.idempotencyKey!,
    });

    expect(response.sessionId).toBe(sessionId);
    expect(tx.deviceBackupUploadSession.create).not.toHaveBeenCalled();
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
  });

  it('retires an expired key and creates a fresh session with the same key', async () => {
    state = {
      ...session,
      status: DeviceBackupUploadStatus.EXPIRED,
      expiresAt: new Date(Date.now() - 1_000),
    };

    const response = await service.createUpload(userId, {
      name: 'restored-archive.bin',
      mimeType: session.mimeType,
      sizeBytes: bytes.length + 1,
      sha256: '1'.repeat(64),
      idempotencyKey: session.idempotencyKey!,
    });

    expect(response.sessionId).not.toBe(sessionId);
    expect(state.idempotencyKey).toBe(session.idempotencyKey);
    expect(state.status).toBe(DeviceBackupUploadStatus.OPEN);
    expect(state.originalName).toBe('restored-archive.bin');
    expect(tx.deviceBackupUploadSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: sessionId,
        idempotencyKey: session.idempotencyKey,
        status: DeviceBackupUploadStatus.EXPIRED,
      }),
      data: { idempotencyKey: null },
    }));
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageReservedBytes: { increment: BigInt(bytes.length + 1) } },
    }));
  });

  it('expires and releases a stale open reservation before reusing its key', async () => {
    state = { ...session, expiresAt: new Date(Date.now() - 1_000) };

    const response = await service.createUpload(userId, {
      name: session.originalName,
      mimeType: session.mimeType,
      sizeBytes: bytes.length,
      sha256,
      idempotencyKey: session.idempotencyKey!,
    });

    expect(response.sessionId).not.toBe(sessionId);
    expect(tx.deviceBackupUploadSession.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: sessionId,
        status: { in: [DeviceBackupUploadStatus.OPEN, DeviceBackupUploadStatus.FINALIZING] },
        expiresAt: expect.objectContaining({ lte: expect.any(Date) }),
      }),
      data: { status: DeviceBackupUploadStatus.EXPIRED, idempotencyKey: null },
    }));
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageReservedBytes: { decrement: BigInt(bytes.length) } },
    }));
  });

  it('returns one fresh session when expired-key creates race', async () => {
    state = {
      ...session,
      status: DeviceBackupUploadStatus.EXPIRED,
      expiresAt: new Date(Date.now() - 1_000),
    };
    const dto = {
      name: session.originalName,
      mimeType: session.mimeType,
      sizeBytes: bytes.length,
      sha256,
      idempotencyKey: session.idempotencyKey!,
    };

    const results = await Promise.all([
      service.createUpload(userId, dto),
      service.createUpload(userId, dto),
    ]);

    expect(results[0].sessionId).toBe(results[1].sessionId);
    expect(tx.deviceBackupUploadSession.create).toHaveBeenCalledTimes(1);
    expect(tx.subscription.updateMany).toHaveBeenCalledTimes(1);
  });

  it('persists part state and completes to a regular personal StoredFile', async () => {
    state.idempotencyKey = null;
    const created = await service.createUpload(userId, {
      name: 'archive.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: bytes.length,
      sha256,
      idempotencyKey: 'backup-2026-01',
    });
    expect(created.status).toBe(DeviceBackupUploadStatus.OPEN);
    const createdSessionId = created.sessionId;
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageReservedBytes: { increment: BigInt(bytes.length) } },
    }));

    await expect(service.uploadPart(userId, createdSessionId, 0, {
      buffer: bytes,
      originalname: 'part',
      mimetype: 'application/octet-stream',
      size: bytes.length,
    })).resolves.toEqual({ partNumber: 0, sizeBytes: String(bytes.length), sha256 });
    expect(partUpsert).toHaveBeenCalled();
    expect(artifactRecords).toEqual([expect.objectContaining({
      sessionId: createdSessionId,
      objectKey: expect.stringContaining('/parts/'),
    })]);
    expect(prisma.deviceBackupUploadArtifact.create.mock.invocationCallOrder[0])
      .toBeLessThan(objects.put.mock.invocationCallOrder[0]);

    const result = await service.completeUpload(userId, createdSessionId);
    expect(result).toMatchObject({ id: file.id, name: 'archive.bin', sizeBytes: String(bytes.length) });
    expect(tx.storedFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        userId,
        workspaceId: null,
        eventId: null,
        objectKey: `${userId}/device-backup/${createdSessionId}/file`,
        status: StoredFileStatus.READY,
        quotaReserved: false,
        contentHash: sha256,
      }),
    }));
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        storageReservedBytes: { decrement: BigInt(bytes.length) },
        storageUsedBytes: { increment: BigInt(bytes.length) },
      },
    }));
    expect(completed).toBe(true);
  });

  it('retries finalization after a transient serializable transaction conflict', async () => {
    state = { ...session, status: DeviceBackupUploadStatus.FINALIZING };
    partRecords.push({
      sessionId,
      partNumber: 0,
      objectKey: `${userId}/device-backup/${sessionId}/parts/part-0`,
      sizeBytes: BigInt(bytes.length),
      contentHash: sha256,
    });
    prisma.storedFile.findFirst.mockResolvedValue(file);
    objects.get.mockImplementation(async () => ({ body: Readable.from([bytes]) }));
    prisma.$transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError(
      'Transaction write conflict',
      { code: 'P2034', clientVersion: 'test' },
    ));

    await expect(service.completeUpload(userId, sessionId))
      .resolves.toMatchObject({ id: file.id, name: 'archive.bin' });

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(completed).toBe(true);
  });

  it('allows concurrent completion retries without a unique-artifact 500', async () => {
    state = { ...session, status: DeviceBackupUploadStatus.FINALIZING };
    partRecords.push({
      sessionId,
      partNumber: 0,
      objectKey: `${userId}/device-backup/${sessionId}/parts/part-0`,
      sizeBytes: BigInt(bytes.length),
      contentHash: sha256,
    });
    prisma.storedFile.findFirst.mockResolvedValue(file);
    objects.get.mockImplementation(async () => ({ body: Readable.from([bytes]) }));

    const results = await Promise.all([
      service.completeUpload(userId, sessionId),
      service.completeUpload(userId, sessionId),
    ]);

    expect(results).toEqual([
      expect.objectContaining({ id: file.id, sizeBytes: String(bytes.length) }),
      expect.objectContaining({ id: file.id, sizeBytes: String(bytes.length) }),
    ]);
    expect(prisma.deviceBackupUploadArtifact.upsert).toHaveBeenCalledWith({
      where: { objectKey: session.objectKey },
      create: { sessionId, objectKey: session.objectKey },
      update: {},
    });
    expect(artifactRecords.filter((artifact) => artifact.objectKey === session.objectKey)).toHaveLength(1);
  });

  it('creates a personal file from a zero-byte upload without any parts', async () => {
    const emptySha256 = createHash('sha256').digest('hex');
    const created = await service.createUpload(userId, {
      name: 'empty.bin',
      mimeType: 'application/octet-stream',
      sizeBytes: 0,
      sha256: emptySha256,
    });
    expect(created).toMatchObject({ partCount: 0, sizeBytes: '0' });
    expect(created.status).toBe(DeviceBackupUploadStatus.OPEN);

    tx.storedFile.create.mockResolvedValueOnce({ ...file, sizeBytes: 0n });
    const result = await service.completeUpload(userId, created.sessionId);

    expect(result).toMatchObject({ id: file.id, sizeBytes: '0' });
    expect(prisma.deviceBackupUploadPart.findMany).toHaveBeenCalledWith({
      where: { sessionId: created.sessionId },
      orderBy: { partNumber: 'asc' },
    });
    expect(objects.get).not.toHaveBeenCalled();
    expect(objects.putAndHash).toHaveBeenCalledWith(
      `${userId}/device-backup/${created.sessionId}/file`,
      expect.objectContaining({ size: 0 }),
      'application/octet-stream',
      { allowEmpty: true },
    );
    expect(tx.storedFile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        sizeBytes: 0n,
        contentHash: emptySha256,
      }),
    }));
  });

  it('rejects a manifest hash mismatch and releases the reservation', async () => {
    state = { ...session, status: DeviceBackupUploadStatus.FINALIZING, sha256: '0'.repeat(64) };
    partRecords.push({
      sessionId,
      partNumber: 0,
      objectKey: `${userId}/part-0`,
      sizeBytes: BigInt(bytes.length),
      contentHash: sha256,
    });
    await expect(service.completeUpload(userId, sessionId)).rejects.toBeInstanceOf(BadRequestException);
    expect(state.status).toBe(DeviceBackupUploadStatus.EXPIRED);
    expect(tx.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { storageReservedBytes: { decrement: BigInt(bytes.length) } },
    }));
    expect(tx.storedFile.create).not.toHaveBeenCalled();
  });

  it('removes a part object when its database write fails', async () => {
    state.idempotencyKey = null;
    tx.deviceBackupUploadSession.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.uploadPart(userId, sessionId, 0, {
      buffer: bytes,
      originalname: 'part',
      mimetype: 'text/plain',
      size: bytes.length,
    })).rejects.toThrow('no longer accepting parts');

    expect(objects.delete).toHaveBeenCalledWith(expect.stringMatching(
      new RegExp(`^${userId}/device-backup/${sessionId}/parts/`),
    ));
  });

  it('re-queues an artifact when object-store deletion fails', async () => {
    tx.deviceBackupUploadSession.updateMany.mockResolvedValueOnce({ count: 0 });
    objects.delete.mockRejectedValueOnce(new Error('temporary object-store error'));

    await expect(service.uploadPart(userId, sessionId, 0, {
      buffer: bytes,
      originalname: 'part',
      mimetype: 'application/octet-stream',
      size: bytes.length,
    })).rejects.toThrow('no longer accepting parts');

    expect(prisma.deviceBackupUploadArtifact.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { objectKey: expect.stringMatching(/\/parts\//) },
    }));
  });

  it('uses batched session artifact relations during cleanup instead of per-session reads', async () => {
    prisma.deviceBackupUploadSession.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{
        ...state,
        status: DeviceBackupUploadStatus.COMPLETED,
        artifactsCleanedAt: null,
        parts: [{ objectKey: `${userId}/part` }],
        artifacts: [{ objectKey: `${userId}/artifact` }],
      }]);

    await service.cleanupExpiredUploads();

    expect(prisma.deviceBackupUploadPart.findMany).not.toHaveBeenCalled();
    expect(prisma.deviceBackupUploadArtifact.findMany).not.toHaveBeenCalled();
    expect(objects.delete).toHaveBeenCalledWith(`${userId}/part`);
    expect(objects.delete).toHaveBeenCalledWith(`${userId}/artifact`);
  });

  it('rejects invalid MIME metadata before reserving quota', async () => {
    await expect(service.createUpload(userId, {
      name: 'archive.bin',
      mimeType: 'text/plain\r\nX-Injected: yes',
      sizeBytes: bytes.length,
      sha256,
    })).rejects.toThrow('MIME type is invalid');
    expect(tx.subscription.updateMany).not.toHaveBeenCalled();
  });

  it('never cancels or removes the finalized cloud object', async () => {
    state = {
      ...session,
      status: DeviceBackupUploadStatus.COMPLETED,
      storedFileId: file.id,
    };
    await expect(service.cancelUpload(userId, sessionId)).rejects.toThrow('completed backup upload');
    expect(objects.delete).not.toHaveBeenCalled();
  });
});
