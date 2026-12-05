jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    NotFoundException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
    UnauthorizedException: MockHttpException,
  };
});

import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { getOnlyOfficeSettings, OnlyOfficeService, signOnlyOfficeJwt, verifyOnlyOfficeJwt } from './onlyoffice.service';

describe('ONLYOFFICE integration', () => {
  const secret = 'onlyoffice-test-secret-that-is-long-enough-123';
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ONLYOFFICE_DOCUMENT_SERVER_URL: process.env.ONLYOFFICE_DOCUMENT_SERVER_URL,
    ONLYOFFICE_API_PUBLIC_URL: process.env.ONLYOFFICE_API_PUBLIC_URL,
    ONLYOFFICE_JWT_SECRET: process.env.ONLYOFFICE_JWT_SECRET,
  };
  const sessionCreate = jest.fn();
  const sessionDeleteMany = jest.fn();
  const sessionFindFirst = jest.fn();
  const sessionFindUnique = jest.fn();
  const storedFileFindFirst = jest.fn();
  const personalConfig = jest.fn();
  const personalReplace = jest.fn();
  const personalDownload = jest.fn();
  const workspaceConfig = jest.fn();
  const workspaceReplace = jest.fn();
  const workspaceDownload = jest.fn();

  const service = new OnlyOfficeService(
    {
      onlyOfficeEditorSession: {
        create: sessionCreate,
        deleteMany: sessionDeleteMany,
        findFirst: sessionFindFirst,
        findUnique: sessionFindUnique,
      },
      storedFile: { findFirst: storedFileFindFirst },
    } as never,
    {
      getOnlyOfficeDocument: personalConfig,
      replaceContent: personalReplace,
      download: personalDownload,
    } as never,
    {
      getOnlyOfficeDocument: workspaceConfig,
      replaceContent: workspaceReplace,
      download: workspaceDownload,
    } as never,
  );

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.ONLYOFFICE_DOCUMENT_SERVER_URL = 'https://docs.example.test';
    process.env.ONLYOFFICE_API_PUBLIC_URL = 'https://api.example.test';
    process.env.ONLYOFFICE_JWT_SECRET = secret;
    sessionCreate.mockReset().mockResolvedValue({});
    sessionDeleteMany.mockReset().mockResolvedValue({ count: 0 });
    sessionFindFirst.mockReset();
    sessionFindUnique.mockReset();
    storedFileFindFirst.mockReset();
    personalConfig.mockReset().mockResolvedValue({
      id: 'file-1',
      objectKey: 'user-1/object-1',
      originalName: 'report.docx',
    });
    personalReplace.mockReset().mockResolvedValue({});
    personalDownload.mockReset();
    workspaceConfig.mockReset();
    workspaceReplace.mockReset().mockResolvedValue({});
    workspaceDownload.mockReset();
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('disables the integration when any required URL or JWT setting is absent', async () => {
    expect(getOnlyOfficeSettings({
      NODE_ENV: 'test',
      ONLYOFFICE_DOCUMENT_SERVER_URL: 'https://docs.example.test',
      ONLYOFFICE_API_PUBLIC_URL: 'https://api.example.test',
    } as NodeJS.ProcessEnv)).toBeNull();
    delete process.env.ONLYOFFICE_JWT_SECRET;
    await expect(service.personalConfig('user-1', 'file-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('returns the agreed mobile config with its type and dimensions covered by the JWT', async () => {
    const result = await service.personalConfig('user-1', 'file-1');
    expect(result.documentServerUrl).toBe('https://docs.example.test');
    expect(result.config).toMatchObject({
      type: 'mobile',
      width: '100%',
      height: '100%',
      document: {
        fileType: 'docx',
        title: 'report.docx',
        permissions: { edit: true, download: true },
      },
      editorConfig: {
        callbackUrl: 'https://api.example.test/api/v1/onlyoffice/callback',
        mode: 'edit',
      },
    });
    const token = (result.config as { token: string }).token;
    expect(verifyOnlyOfficeJwt(token, secret)).toMatchObject({
      type: 'mobile',
      width: '100%',
      height: '100%',
      document: { fileType: 'docx', title: 'report.docx' },
    });
    expect(sessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ storedFileId: 'file-1', userId: 'user-1', workspaceId: null }),
    }));
    const configWithDocument = result.config as unknown as { document: { url: string } };
    expect(configWithDocument.document.url).toContain('/api/v1/onlyoffice/download/');
    expect(configWithDocument.document.url).not.toContain('imara_session');
  });

  it('rejects invalid signatures and mismatched callback identity', async () => {
    await expect(service.callback({ key: 'doc-key', status: 1 }, undefined))
      .rejects.toBeInstanceOf(UnauthorizedException);
    const token = signOnlyOfficeJwt({ key: 'another-key', status: 1 }, secret);
    await expect(service.callback({ key: 'doc-key', status: 1 }, `Bearer ${token}`))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(sessionFindFirst).not.toHaveBeenCalled();
  });

  it('rejects a validly signed callback for an unknown document session', async () => {
    sessionFindFirst.mockResolvedValue(null);
    const token = signOnlyOfficeJwt({ key: 'unknown-key', status: 1 }, secret);
    await expect(service.callback({ key: 'unknown-key', status: 1 }, token))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects callback download URLs outside the configured document-server origin', async () => {
    sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      storedFileId: 'file-1',
      userId: 'user-1',
      workspaceId: null,
      documentKey: 'doc-key',
      baseObjectKey: 'user-1/object-1',
      lastCallbackId: null,
      completedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const payload = { key: 'doc-key', status: 2, url: 'http://127.0.0.1/admin' };
    const token = signOnlyOfficeJwt(payload, secret);
    await expect(service.callback(payload, token)).rejects.toBeInstanceOf(ForbiddenException);
    expect(storedFileFindFirst).not.toHaveBeenCalled();
  });

  it('saves an authenticated callback through versioned replacement with the session base key', async () => {
    sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      storedFileId: 'file-1',
      userId: 'user-1',
      workspaceId: null,
      documentKey: 'doc-key',
      baseObjectKey: 'user-1/object-1',
      lastCallbackId: null,
      completedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    storedFileFindFirst.mockResolvedValue({
      originalName: 'report.docx',
      objectKey: 'user-1/object-1',
      encrypted: false,
    });
    const payload = { key: 'doc-key', status: 2, url: 'https://docs.example.test/cache/report.docx' };
    const token = signOnlyOfficeJwt({ payload }, secret);
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(Buffer.from('PK-file'), { status: 200 }));
    try {
      await expect(service.callback(payload, `Bearer ${token}`)).resolves.toEqual({ error: 0 });
      expect(personalReplace).toHaveBeenCalledWith(
        'user-1',
        'file-1',
        expect.objectContaining({ originalname: 'report.docx', mimetype: expect.stringContaining('wordprocessingml') }),
        'Edited in ONLYOFFICE',
        expect.objectContaining({
          sessionId: 'session-1',
          expectedObjectKey: 'user-1/object-1',
          complete: true,
        }),
      );
    } finally {
      fetch.mockRestore();
    }
  });

  it('rejects malformed or tampered JWTs', () => {
    const token = signOnlyOfficeJwt({ key: 'key' }, secret);
    expect(() => verifyOnlyOfficeJwt(token, 'wrong-secret')).toThrow(UnauthorizedException);
    expect(() => verifyOnlyOfficeJwt('not-a-jwt', secret)).toThrow(UnauthorizedException);
  });
});
