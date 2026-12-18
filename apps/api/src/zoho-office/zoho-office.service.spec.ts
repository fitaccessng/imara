import { createHash, createHmac } from 'node:crypto';

jest.mock('@nestjs/common', () => {
  class HttpException extends Error {}
  class Logger {
    warn = jest.fn();
    error = jest.fn();
  }
  return {
    BadGatewayException: HttpException,
    BadRequestException: HttpException,
    ConflictException: HttpException,
    ForbiddenException: HttpException,
    Injectable: () => (target: unknown) => target,
    Logger,
    NotFoundException: HttpException,
    ServiceUnavailableException: HttpException,
    UnauthorizedException: HttpException,
  };
});

import { ZohoOfficeService } from './zoho-office.service';

describe('ZohoOfficeService save callback', () => {
  const sessionId = 'c0d0c56c-5531-4abd-a100-5b66f4aa4592';
  const callbackSecret = 'test-callback-secret-that-is-long-enough-123';
  const originalEnvironment = {
    apiKey: process.env.ZOHO_OFFICE_INTEGRATOR_API_KEY,
    callbackSecret: process.env.ZOHO_OFFICE_INTEGRATOR_CALLBACK_SECRET,
    publicApiUrl: process.env.ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL,
  };

  afterEach(() => {
    if (originalEnvironment.apiKey === undefined) delete process.env.ZOHO_OFFICE_INTEGRATOR_API_KEY;
    else process.env.ZOHO_OFFICE_INTEGRATOR_API_KEY = originalEnvironment.apiKey;
    if (originalEnvironment.callbackSecret === undefined) delete process.env.ZOHO_OFFICE_INTEGRATOR_CALLBACK_SECRET;
    else process.env.ZOHO_OFFICE_INTEGRATOR_CALLBACK_SECRET = originalEnvironment.callbackSecret;
    if (originalEnvironment.publicApiUrl === undefined) delete process.env.ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL;
    else process.env.ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL = originalEnvironment.publicApiUrl;
  });

  it('accepts a signed save when Zoho includes its own opaque document id field', async () => {
    process.env.ZOHO_OFFICE_INTEGRATOR_API_KEY = 'test-api-key';
    process.env.ZOHO_OFFICE_INTEGRATOR_CALLBACK_SECRET = callbackSecret;
    process.env.ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL = 'https://api.example.test';
    const expires = String(Date.now() + 60_000);
    const signature = createHmac('sha256', callbackSecret)
      .update(`${sessionId}\n${expires}`)
      .digest('hex');
    const session = {
      id: sessionId,
      storedFileId: '4a2410ce-4e71-48cb-9651-ecb905df95c0',
      userId: '2d4684bb-3d25-4c3f-a942-2ffab833ca93',
      workspaceId: null,
      baseObjectKey: 'user/files/current-version',
      originalName: 'notes.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      canEdit: true,
      lastSaveHash: null,
      lastSavedAt: null,
      lastSaveError: null,
      expiresAt: new Date(Number(expires)),
    };
    const content = Buffer.from('edited document');
    const contentHash = createHash('sha256').update(content).digest('hex');
    const sessionUpdate = jest.fn().mockResolvedValue({ count: 1 });
    const fileLookup = jest.fn()
      .mockResolvedValueOnce({ objectKey: session.baseObjectKey, contentHash: 'previous-hash' })
      .mockResolvedValueOnce({ objectKey: 'user/files/new-version', contentHash });
    const replaceContent = jest.fn().mockResolvedValue(undefined);
    const service = new ZohoOfficeService(
      {
        zohoOfficeEditorSession: {
          findFirst: jest.fn().mockResolvedValue(session),
          updateMany: sessionUpdate,
        },
        storedFile: { findFirst: fileLookup },
      } as never,
      { replaceContent } as never,
      {} as never,
    );

    const result = await service.saveCallback(
      sessionId,
      expires,
      signature,
      [{ buffer: content, size: content.length } as Express.Multer.File],
      { id: 'opaque-zoho-document-id' },
    );

    expect(result).toEqual({ status: 'saved' });
    expect(replaceContent).toHaveBeenCalledTimes(1);
    expect(sessionUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastSaveHash: contentHash }),
    }));
  });
});