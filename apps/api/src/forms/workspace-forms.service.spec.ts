jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    ForbiddenException: MockHttpException,
    NotFoundException: MockHttpException,
  };
});

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { WorkspaceFormsService } from './workspace-forms.service';

describe('WorkspaceFormsService', () => {
  const authorizeWorkspace = jest.fn();
  const requireWriteAccess = jest.fn();
  const formFindFirst = jest.fn();
  const formFindMany = jest.fn();
  const formCreate = jest.fn();
  const formUpdateMany = jest.fn();
  const formUpdate = jest.fn();
  const responseCreate = jest.fn();
  const formUploadCreate = jest.fn();
  const formUploadFindMany = jest.fn();
  const formUploadUpdateMany = jest.fn();
  const shareTokenCreate = jest.fn();
  const shareTokenUpsert = jest.fn();
  const shareTokenDeleteMany = jest.fn();
  const shareTokenFindMany = jest.fn();
  const storageUpload = jest.fn();
  const storageDelete = jest.fn();
  const tx = {
    workspaceFormResponse: { create: responseCreate },
    workspaceFormUpload: { updateMany: formUploadUpdateMany },
    workspaceForm: { updateMany: formUpdateMany, update: formUpdate },
    workspaceFormShareToken: {
      create: shareTokenCreate, upsert: shareTokenUpsert, deleteMany: shareTokenDeleteMany,
    },
  };
  const prisma = {
    workspaceForm: {
      findFirst: formFindFirst, findMany: formFindMany, create: formCreate,
      updateMany: formUpdateMany, update: formUpdate,
    },
    workspaceFormResponse: { create: responseCreate, count: jest.fn(), findMany: jest.fn() },
    workspaceFormUpload: { create: formUploadCreate, findMany: formUploadFindMany, updateMany: formUploadUpdateMany },
    workspaceFormShareToken: { findMany: shareTokenFindMany },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const service = new WorkspaceFormsService(
    prisma as never,
    { authorizeWorkspace } as never,
    { requireWriteAccess } as never,
    { upload: storageUpload, deleteFile: storageDelete } as never,
  );
  const schema = {
    questions: [
      { id: 'email', prompt: 'Contact email', type: 'EMAIL', required: true },
      { id: 'amount', prompt: 'Quantity', type: 'NUMBER', required: true },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    authorizeWorkspace.mockResolvedValue({ status: 'ACTIVE', role: 'OWNER' });
    requireWriteAccess.mockResolvedValue(undefined);
  });

  it('only publishes safe form fields and returns a submission receipt without owner data', async () => {
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', title: 'Inquiry', description: null, schema,
    });
    responseCreate.mockResolvedValue({ id: 'response-id', submittedAt: new Date('2026-01-01T00:00:00Z') });

    const token = 'a'.repeat(43);
    await expect(service.getPublic(token)).resolves.toEqual({
      id: 'form-id', title: 'Inquiry', description: null, schema,
    });
    await expect(service.submit(token, {
      name: ' Ada ', email: 'ADA@example.com', answers: { email: 'USER@example.com', amount: 0 },
    })).resolves.toEqual({ id: 'response-id', submittedAt: new Date('2026-01-01T00:00:00Z') });
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const publicFormLookup = {
      OR: [{ tokenHash }, { shareTokens: { some: { tokenHash } } }],
      publishedAt: { not: null },
      revokedAt: null,
    };
    expect(formFindFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: publicFormLookup }));
    expect(formFindFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: publicFormLookup }));
    expect(responseCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        workspaceId: 'workspace-id', formId: 'form-id', respondentName: 'Ada',
        respondentEmail: 'ada@example.com', answers: { email: 'user@example.com', amount: 0 },
      }),
      select: { id: true, submittedAt: true },
    }));
    expect(JSON.stringify(await service.getPublic('a'.repeat(43)))).not.toContain('ownerUserId');
  });

  it('rejects malformed public tokens without querying forms or creating responses', async () => {
    for (const token of ['a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`]) {
      await expect(service.getPublic(token)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.submit(token, {
        name: 'Ada', email: 'ada@example.com', answers: {},
      })).rejects.toBeInstanceOf(NotFoundException);
    }

    expect(formFindFirst).not.toHaveBeenCalled();
    expect(responseCreate).not.toHaveBeenCalled();
  });

  it('marks forms active from either new share tokens or the legacy tokenHash', async () => {
    formFindMany.mockResolvedValue([
      {
        id: 'new-token-form', publishedAt: new Date(), revokedAt: null, tokenHash: null,
        shareTokens: [{ id: 'share-token-id' }], _count: { responses: 0 },
      },
      {
        id: 'legacy-form', publishedAt: new Date(), revokedAt: null, tokenHash: 'a'.repeat(64),
        shareTokens: [], _count: { responses: 1 },
      },
      {
        id: 'revoked-form', publishedAt: new Date(), revokedAt: new Date(), tokenHash: 'b'.repeat(64),
        shareTokens: [], _count: { responses: 2 },
      },
    ]);

    await expect(service.list('workspace-id', 'owner-id')).resolves.toEqual([
      expect.objectContaining({ id: 'new-token-form', shareActive: true }),
      expect.objectContaining({ id: 'legacy-form', shareActive: true }),
      expect.objectContaining({ id: 'revoked-form', shareActive: false }),
    ]);
  });

  it('rejects unknown, invalid and missing required answers before writing a response', async () => {
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', title: 'Inquiry', description: null, schema,
    });
    await expect(service.submit('a'.repeat(43), {
      name: 'Ada', email: 'ada@example.com', answers: { unknown: 'value' },
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.submit('a'.repeat(43), {
      name: 'Ada', email: 'ada@example.com', answers: { email: 'not-an-email', amount: 4 },
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.submit('a'.repeat(43), {
      name: 'Ada', email: 'ada@example.com', answers: { email: 'ada@example.com' },
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(responseCreate).not.toHaveBeenCalled();
  });

  it('stores only a SHA-256 token hash and returns the raw token at share time', async () => {
    const form = {
      id: 'form-id', workspaceId: 'workspace-id', ownerUserId: 'owner-id', schema,
      publishedAt: null, updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    formFindFirst.mockResolvedValue(form);
    formUpdateMany.mockResolvedValue({ count: 1 });
    const result = await service.share('workspace-id', 'owner-id', 'form-id');
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const update = formUpdateMany.mock.calls[0][0];
    expect(update.data.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(update.data.tokenHash).not.toBe(result.token);
    expect(shareTokenCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: 'workspace-id', formId: 'form-id',
        tokenHash: createHash('sha256').update(result.token).digest('hex'),
      }),
    });
    expect(JSON.stringify(shareTokenCreate.mock.calls)).not.toContain(result.token);
    expect(update.data.revokedAt).toBeNull();
  });

  it('keeps successive share links active and adopts legacy active hashes', async () => {
    const legacyHash = 'b'.repeat(64);
    const firstForm = {
      id: 'form-id', workspaceId: 'workspace-id', ownerUserId: 'owner-id', schema,
      publishedAt: new Date('2026-01-01T00:00:00Z'), revokedAt: null,
      tokenHash: legacyHash, updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    const secondForm = { ...firstForm, tokenHash: null, updatedAt: new Date('2026-01-02T00:00:00Z') };
    formFindFirst.mockResolvedValueOnce(firstForm).mockResolvedValueOnce(secondForm);
    formUpdateMany.mockResolvedValue({ count: 1 });

    const first = await service.share('workspace-id', 'owner-id', 'form-id');
    const second = await service.share('workspace-id', 'owner-id', 'form-id');

    expect(first.token).not.toBe(second.token);
    expect(shareTokenUpsert).toHaveBeenCalledWith({
      where: { tokenHash: legacyHash },
      create: { workspaceId: 'workspace-id', formId: 'form-id', tokenHash: legacyHash },
      update: {},
    });
    expect(shareTokenCreate).toHaveBeenCalledTimes(2);
    const storedHashes = shareTokenCreate.mock.calls.map(([args]) => args.data.tokenHash);
    expect(storedHashes).toEqual([
      createHash('sha256').update(first.token).digest('hex'),
      createHash('sha256').update(second.token).digest('hex'),
    ]);
    expect(formUpdateMany.mock.calls.map(([args]) => args.data.tokenHash)).toEqual(storedHashes);
  });

  it('revokes the compatibility token and all multi-token links on disable', async () => {
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', ownerUserId: 'owner-id', tokenHash: 'a'.repeat(64),
    });
    await service.revoke('workspace-id', 'owner-id', 'form-id');
    expect(shareTokenDeleteMany).toHaveBeenCalledWith({ where: { workspaceId: 'workspace-id', formId: 'form-id' } });
    expect(formUpdate).toHaveBeenCalledWith({
      where: { id: 'form-id' },
      data: { tokenHash: null, revokedAt: expect.any(Date), publishedAt: null },
    });
  });

  it('honors write restrictions and rejects malformed form schemas', async () => {
    requireWriteAccess.mockRejectedValue(new Error('read only'));
    await expect(service.create('workspace-id', 'user-id', {
      title: 'Bad', schema: { questions: [] },
    })).rejects.toThrow('read only');
    requireWriteAccess.mockResolvedValue(undefined);
    await expect(service.create('workspace-id', 'user-id', {
      title: 'Bad', schema: { questions: [{ id: 'x', prompt: '', type: 'EMAIL', required: false, extra: true }] },
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(formCreate).not.toHaveBeenCalled();
  });

  it('accepts only scoped file answers and creates uploads through workspace quota storage', async () => {
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', title: 'Inquiry', description: null,
      schema: { questions: [{ id: 'attachment', prompt: 'Attach a PDF', type: 'FILE_UPLOAD', required: true }] },
      workspace: { ownerUserId: 'workspace-owner' },
    });
    storageUpload.mockResolvedValue({
      id: 'file-id', originalName: 'evidence.pdf', mimeType: 'application/pdf', sizeBytes: '100',
    });
    formUploadCreate.mockResolvedValue({});
    const pdf = Buffer.from('%PDF-1.7 safe sample');
    await expect(service.uploadPublicFile('a'.repeat(43), 'attachment', {
      buffer: pdf, size: pdf.length, originalname: 'evidence.pdf', mimetype: 'application/pdf',
    })).resolves.toEqual({
      fileId: 'file-id', originalName: 'evidence.pdf', mimeType: 'application/pdf', sizeBytes: '100',
    });
    expect(storageUpload).toHaveBeenCalledWith(
      'workspace-id', 'workspace-owner', expect.objectContaining({ mimetype: 'application/pdf' }), undefined,
    );
    expect(formUploadCreate).toHaveBeenCalledWith({
      data: { workspaceId: 'workspace-id', formId: 'form-id', questionId: 'attachment', fileId: 'file-id' },
    });
  });

  it('only accepts an unconsumed upload staged for the same form question', async () => {
    const fileId = 'c8c0f84a-99ae-4a46-8d81-90a0fc1450af';
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', title: 'Inquiry', description: null,
      schema: { questions: [{ id: 'attachment', prompt: 'Attach', type: 'FILE_UPLOAD', required: true }] },
    });
    formUploadFindMany.mockResolvedValue([{ questionId: 'attachment', fileId }]);
    responseCreate.mockResolvedValue({ id: 'response-id', submittedAt: new Date() });
    formUploadUpdateMany.mockResolvedValue({ count: 1 });
    await expect(service.submit('a'.repeat(43), {
      name: 'Respondent', email: 'r@example.com', answers: { attachment: fileId },
    })).resolves.toMatchObject({ id: 'response-id' });
    expect(formUploadFindMany).toHaveBeenCalledTimes(1);
    expect(formUploadFindMany).toHaveBeenCalledWith({
      where: {
        workspaceId: 'workspace-id',
        formId: 'form-id',
        responseId: null,
        OR: [{ questionId: 'attachment', fileId }],
        file: { is: { status: 'READY', deletedAt: null } },
      },
      select: { questionId: true, fileId: true },
    });
    expect(formUploadUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 'workspace-id', formId: 'form-id', fileId: { in: [fileId] }, responseId: null },
      data: { responseId: 'response-id' },
    }));
  });

  it('validates multiple file answers with one scoped query', async () => {
    const firstFileId = 'c8c0f84a-99ae-4a46-8d81-90a0fc1450af';
    const secondFileId = 'd8c0f84a-99ae-4a46-8d81-90a0fc1450af';
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', title: 'Inquiry', description: null,
      schema: { questions: [
        { id: 'first', prompt: 'First', type: 'FILE_UPLOAD', required: true },
        { id: 'second', prompt: 'Second', type: 'FILE_UPLOAD', required: true },
      ] },
    });
    formUploadFindMany.mockResolvedValue([
      { questionId: 'first', fileId: firstFileId },
      { questionId: 'second', fileId: secondFileId },
    ]);
    responseCreate.mockResolvedValue({ id: 'response-id', submittedAt: new Date() });
    formUploadUpdateMany.mockResolvedValue({ count: 2 });

    await expect(service.submit('a'.repeat(43), {
      name: 'Respondent',
      email: 'r@example.com',
      answers: { first: firstFileId, second: secondFileId },
    })).resolves.toMatchObject({ id: 'response-id' });
    expect(formUploadFindMany).toHaveBeenCalledTimes(1);
    expect(formUploadFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        OR: [
          { questionId: 'first', fileId: firstFileId },
          { questionId: 'second', fileId: secondFileId },
        ],
      }),
    }));
  });

  it('rejects a file answer unless every uploaded file matches its question', async () => {
    const fileId = 'c8c0f84a-99ae-4a46-8d81-90a0fc1450af';
    formFindFirst.mockResolvedValue({
      id: 'form-id', workspaceId: 'workspace-id', title: 'Inquiry', description: null,
      schema: { questions: [{ id: 'attachment', prompt: 'Attach', type: 'FILE_UPLOAD', required: true }] },
    });
    formUploadFindMany.mockResolvedValue([]);

    await expect(service.submit('a'.repeat(43), {
      name: 'Respondent', email: 'r@example.com', answers: { attachment: fileId },
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(formUploadFindMany).toHaveBeenCalledTimes(1);
    expect(responseCreate).not.toHaveBeenCalled();
  });
});
