import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService, type OnlyOfficeSaveContext, type UploadInput } from '../storage/storage.service';
import { WorkspaceStorageService } from '../workspaces/workspace-storage.service';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SIGNED_URL_TTL_SECONDS = 15 * 60;
const EDITOR_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const MAX_DOCUMENT_BYTES = 500 * 1024 * 1024;
const CALLBACK_PATH = '/api/v1/onlyoffice/callback';
const MIME_TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const DOCUMENT_TYPES: Record<string, string> = { docx: 'word', xlsx: 'cell', pptx: 'slide' };

export interface OnlyOfficeSettings {
  documentServerUrl: string;
  documentServerOrigin: string;
  apiPublicOrigin: string;
  callbackUrl: string;
  jwtSecret: string;
}

interface CallbackPayload {
  key: string;
  status: number;
  url?: string;
  token?: string;
}

interface SignedClaims {
  aud?: string;
  exp?: number;
  [key: string]: unknown;
}

function parseBaseUrl(value: string, setting: string, production: boolean): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ServiceUnavailableException(`${setting} is invalid.`);
  }
  if (
    !['https:', 'http:'].includes(url.protocol)
    || (production && url.protocol !== 'https:')
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== '/'
  ) {
    throw new ServiceUnavailableException(`${setting} must be a public HTTPS base URL in production.`);
  }
  return url;
}

export function getOnlyOfficeSettings(env: NodeJS.ProcessEnv = process.env): OnlyOfficeSettings | null {
  const documentServerValue = env.ONLYOFFICE_DOCUMENT_SERVER_URL?.trim();
  const apiPublicValue = env.ONLYOFFICE_API_PUBLIC_URL?.trim();
  const jwtSecret = env.ONLYOFFICE_JWT_SECRET;
  if (!documentServerValue || !apiPublicValue || !jwtSecret) return null;
  if (jwtSecret.length < 32) {
    throw new ServiceUnavailableException('ONLYOFFICE_JWT_SECRET must contain at least 32 characters.');
  }
  const production = env.NODE_ENV === 'production';
  const documentServer = parseBaseUrl(documentServerValue, 'ONLYOFFICE_DOCUMENT_SERVER_URL', production);
  const apiPublic = parseBaseUrl(apiPublicValue, 'ONLYOFFICE_API_PUBLIC_URL', production);
  return {
    documentServerUrl: documentServer.origin,
    documentServerOrigin: documentServer.origin,
    apiPublicOrigin: apiPublic.origin,
    callbackUrl: `${apiPublic.origin}${CALLBACK_PATH}`,
    jwtSecret,
  };
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function signOnlyOfficeJwt(payload: Record<string, unknown>, secret: string): string {
  const signingInput = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

export function verifyOnlyOfficeJwt(token: string, secret: string): SignedClaims {
  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((segment) => !segment)) {
    throw new UnauthorizedException('Invalid ONLYOFFICE token.');
  }
  let header: { alg?: unknown };
  let claims: SignedClaims;
  try {
    header = JSON.parse(Buffer.from(segments[0], 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'));
  } catch {
    throw new UnauthorizedException('Invalid ONLYOFFICE token.');
  }
  if (!header || header.alg !== 'HS256' || !claims || typeof claims !== 'object' || Array.isArray(claims)) {
    throw new UnauthorizedException('Invalid ONLYOFFICE token.');
  }
  const expected = createHmac('sha256', secret).update(`${segments[0]}.${segments[1]}`).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(segments[2], 'base64url');
  } catch {
    throw new UnauthorizedException('Invalid ONLYOFFICE token.');
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new UnauthorizedException('Invalid ONLYOFFICE token.');
  }
  if (typeof claims.exp === 'number' && claims.exp <= Math.floor(Date.now() / 1000)) {
    throw new UnauthorizedException('ONLYOFFICE token has expired.');
  }
  return claims;
}

function extensionOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase();
}

function assertOfficePayload(value: unknown): asserts value is CallbackPayload {
  if (
    !value
    || typeof value !== 'object'
    || Array.isArray(value)
    || typeof (value as CallbackPayload).key !== 'string'
    || !(value as CallbackPayload).key
    || (value as CallbackPayload).key.length > 128
    || !Number.isInteger((value as CallbackPayload).status)
    || ![1, 2, 3, 4, 6, 7].includes((value as CallbackPayload).status)
  ) {
    throw new BadRequestException('Invalid ONLYOFFICE callback payload.');
  }
  const callback = value as CallbackPayload;
  if ((callback.status === 2 || callback.status === 6) && typeof callback.url !== 'string') {
    throw new BadRequestException('ONLYOFFICE callback is missing the edited document URL.');
  }
}

function callbackId(callback: CallbackPayload): string {
  return createHmac('sha256', 'imara-onlyoffice-callback-id')
    .update(`${callback.key}\n${callback.status}\n${callback.url ?? ''}`)
    .digest('hex');
}

function sameCallbackClaims(claims: SignedClaims, callback: CallbackPayload): boolean {
  const payload = claims.payload && typeof claims.payload === 'object' && !Array.isArray(claims.payload)
    ? claims.payload as Record<string, unknown>
    : claims;
  return payload.key === callback.key
    && payload.status === callback.status
    && ((callback.url === undefined && payload.url === undefined) || payload.url === callback.url);
}

@Injectable()
export class OnlyOfficeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly personalStorage: StorageService,
    private readonly workspaceStorage: WorkspaceStorageService,
  ) {}

  private settings(): OnlyOfficeSettings {
    const settings = getOnlyOfficeSettings();
    if (!settings) throw new ServiceUnavailableException('ONLYOFFICE integration is not configured.');
    return settings;
  }

  async personalConfig(userId: string, fileId: string) {
    const file = await this.personalStorage.getOnlyOfficeDocument(userId, fileId);
    return this.createConfig({
      fileId: file.id,
      userId,
      workspaceId: null,
      objectKey: file.objectKey,
      name: file.originalName,
    });
  }

  async workspaceConfig(workspaceId: string, userId: string, fileId: string) {
    const file = await this.workspaceStorage.getOnlyOfficeDocument(workspaceId, userId, fileId);
    return this.createConfig({
      fileId: file.id,
      userId,
      workspaceId,
      objectKey: file.objectKey,
      name: file.originalName,
    });
  }

  private async createConfig(input: {
    fileId: string;
    userId: string;
    workspaceId: string | null;
    objectKey: string;
    name: string;
  }) {
    const settings = this.settings();
    const extension = extensionOf(input.name);
    const documentType = DOCUMENT_TYPES[extension];
    if (!documentType) {
      throw new BadRequestException('ONLYOFFICE supports DOCX, XLSX, and PPTX files only.');
    }

    await this.prisma.onlyOfficeEditorSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    const sessionId = randomUUID();
    const documentKey = randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await this.prisma.onlyOfficeEditorSession.create({
      data: {
        id: sessionId,
        storedFileId: input.fileId,
        userId: input.userId,
        workspaceId: input.workspaceId,
        documentKey,
        baseObjectKey: input.objectKey,
        expiresAt,
      },
    });
    const urlExp = Math.floor(Date.now() / 1000) + SIGNED_URL_TTL_SECONDS;
    const downloadToken = signOnlyOfficeJwt({
      aud: 'imara-onlyoffice-download',
      exp: urlExp,
      fileId: input.fileId,
      objectKey: input.objectKey,
      sessionId,
    }, settings.jwtSecret);
    const documentUrl = new URL(
      `/api/v1/onlyoffice/download/${sessionId}?token=${encodeURIComponent(downloadToken)}`,
      settings.apiPublicOrigin,
    ).toString();
    const exp = Math.floor(Date.now() / 1000) + EDITOR_TOKEN_TTL_SECONDS;
    const signedConfig: Record<string, unknown> = {
      document: {
        fileType: extension,
        key: documentKey,
        title: input.name,
        url: documentUrl,
        permissions: { edit: true, download: true },
      },
      documentType,
      editorConfig: {
        callbackUrl: settings.callbackUrl,
        lang: 'en',
        mode: 'edit',
        user: { id: input.userId, name: input.userId },
      },
      type: 'mobile',
      width: '100%',
      height: '100%',
      exp,
    };
    return {
      documentServerUrl: settings.documentServerUrl,
      config: {
        ...signedConfig,
        token: signOnlyOfficeJwt(signedConfig, settings.jwtSecret),
      },
    };
  }

  async download(sessionId: string, token: string) {
    const settings = this.settings();
    const claims = verifyOnlyOfficeJwt(token, settings.jwtSecret);
    if (
      claims.aud !== 'imara-onlyoffice-download'
      || claims.sessionId !== sessionId
      || typeof claims.exp !== 'number'
      || claims.exp <= Math.floor(Date.now() / 1000)
    ) {
      throw new UnauthorizedException('Invalid ONLYOFFICE download authorization.');
    }
    const session = await this.prisma.onlyOfficeEditorSession.findFirst({
      where: { id: sessionId, expiresAt: { gt: new Date() } },
      select: {
        id: true,
        storedFileId: true,
        userId: true,
        workspaceId: true,
        baseObjectKey: true,
        completedAt: true,
      },
    });
    if (!session || session.completedAt || claims.fileId !== session.storedFileId || claims.objectKey !== session.baseObjectKey) {
      throw new NotFoundException('ONLYOFFICE document session not found.');
    }
    const storedFile = await this.prisma.storedFile.findFirst({
      where: {
        id: session.storedFileId,
        objectKey: session.baseObjectKey,
        workspaceId: session.workspaceId,
        ...(!session.workspaceId ? { userId: session.userId } : {}),
        status: 'READY',
        deletedAt: null,
        eventId: null,
      },
      select: { encrypted: true },
    });
    if (!storedFile || storedFile.encrypted) throw new NotFoundException('ONLYOFFICE document session not found.');
    return session.workspaceId
      ? this.workspaceStorage.download(session.workspaceId, session.userId, session.storedFileId)
      : this.personalStorage.download(session.userId, session.storedFileId);
  }

  async callback(rawPayload: unknown, authorization: string | undefined, bodyToken?: string) {
    const settings = this.settings();
    assertOfficePayload(rawPayload);
    const callback = rawPayload;
    const token = authorization?.replace(/^Bearer\s+/i, '').trim() || bodyToken;
    if (!token) throw new UnauthorizedException('ONLYOFFICE callback authentication is required.');
    const claims = verifyOnlyOfficeJwt(token, settings.jwtSecret);
    if (!sameCallbackClaims(claims, callback)) {
      throw new UnauthorizedException('ONLYOFFICE callback token does not match the callback payload.');
    }
    const session = await this.prisma.onlyOfficeEditorSession.findFirst({
      where: { documentKey: callback.key, expiresAt: { gt: new Date() } },
    });
    if (!session) throw new NotFoundException('ONLYOFFICE editing session not found.');
    const id = callbackId(callback);
    if (session.lastCallbackId === id || session.completedAt) return { error: 0 };
    if (callback.status !== 2 && callback.status !== 6) return { error: 0 };

    const url = new URL(callback.url!);
    if (
      url.origin !== settings.documentServerOrigin
      || url.username
      || url.password
      || url.hash
      || !['http:', 'https:'].includes(url.protocol)
      || (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')
    ) {
      throw new ForbiddenException('ONLYOFFICE provided an invalid document download URL.');
    }
    const file = await this.prisma.storedFile.findFirst({
      where: {
        id: session.storedFileId,
        workspaceId: session.workspaceId,
        ...(!session.workspaceId ? { userId: session.userId } : {}),
        status: 'READY',
        deletedAt: null,
        eventId: null,
      },
      select: { originalName: true, objectKey: true, encrypted: true },
    });
    if (!file || file.objectKey !== session.baseObjectKey || file.encrypted) {
      throw new ConflictException('The source file changed or is no longer available.');
    }
    const extension = extensionOf(file.originalName);
    const mimetype = MIME_TYPES[extension];
    if (!mimetype) throw new BadRequestException('Unsupported ONLYOFFICE document type.');
    const directory = await mkdtemp(path.join(tmpdir(), 'imara-onlyoffice-'));
    const pathOnDisk = path.join(directory, 'edited-document');
    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok || !response.body || response.status >= 300) {
        throw new ServiceUnavailableException('ONLYOFFICE could not provide the edited document.');
      }
      const declaredLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_DOCUMENT_BYTES) {
        throw new BadRequestException('Edited document exceeds the maximum supported size.');
      }
      let actualSize = 0;
      const sizeLimiter = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          actualSize += chunk.length;
          if (actualSize > MAX_DOCUMENT_BYTES) {
            done(new BadRequestException('Edited document exceeds the maximum supported size.'));
            return;
          }
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body as never), sizeLimiter, createWriteStream(pathOnDisk, { flags: 'wx' }));
      if (actualSize < 1) throw new BadRequestException('ONLYOFFICE returned an empty document.');
      const upload: UploadInput = {
        path: pathOnDisk,
        size: actualSize,
        originalname: file.originalName,
        mimetype,
      };
      const saveContext: OnlyOfficeSaveContext = {
        sessionId: session.id,
        expectedObjectKey: session.baseObjectKey,
        callbackId: id,
        complete: callback.status === 2,
      };
      try {
        if (session.workspaceId) {
          await this.workspaceStorage.replaceContent(
            session.workspaceId,
            session.userId,
            session.storedFileId,
            upload,
            'Edited in ONLYOFFICE',
            saveContext,
          );
        } else {
          await this.personalStorage.replaceContent(
            session.userId,
            session.storedFileId,
            upload,
            'Edited in ONLYOFFICE',
            saveContext,
          );
        }
      } catch (error) {
        const latest = await this.prisma.onlyOfficeEditorSession.findUnique({
          where: { id: session.id },
          select: { lastCallbackId: true },
        });
        if (latest?.lastCallbackId === id) return { error: 0 };
        throw error;
      }
      return { error: 0 };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
