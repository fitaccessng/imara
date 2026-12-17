import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { fileEtag } from '../storage/file-etag';
import { StorageService, type UploadInput } from '../storage/storage.service';
import { WorkspaceStorageService } from '../workspaces/workspace-storage.service';

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_ZOHO_DOCUMENT_BYTES = 10 * 1024 * 1024;
const CALLBACK_PATH = '/api/v1/zoho-office/callback';
const REGION_HOSTS = {
  com: { api: 'https://api.office-integrator.com', sheet: 'https://sheet.zoho.com' },
  eu: { api: 'https://api.office-integrator.eu', sheet: 'https://sheet.zoho.eu' },
  in: { api: 'https://api.office-integrator.in', sheet: 'https://sheet.zoho.in' },
  au: { api: 'https://api.office-integrator.com.au', sheet: 'https://sheet.zoho.com.au' },
  jp: { api: 'https://api.office-integrator.jp', sheet: 'https://sheet.zoho.jp' },
  sa: { api: 'https://api.office-integrator.sa', sheet: 'https://sheet.zoho.sa' },
  ca: { api: 'https://api.office-integrator.ca', sheet: 'https://sheet.zoho.ca' },
  'com.cn': { api: 'https://api.office-integrator.com.cn', sheet: 'https://sheet.zoho.com.cn' },
} as const;
type ZohoRegion = keyof typeof REGION_HOSTS;
type ZohoProduct = 'writer' | 'sheet' | 'show' | 'pdfeditor';

const MIME_TYPES: Record<string, string> = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  txt: 'text/plain',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  pdf: 'application/pdf',
};

const FORMAT_PRODUCTS: Record<string, ZohoProduct> = {
  doc: 'writer',
  docx: 'writer',
  odt: 'writer',
  rtf: 'writer',
  txt: 'writer',
  xls: 'sheet',
  xlsx: 'sheet',
  ods: 'sheet',
  csv: 'sheet',
  ppt: 'show',
  pptx: 'show',
  odp: 'show',
  pdf: 'pdfeditor',
};

interface ZohoSettings {
  apiKey: string;
  callbackSecret: string;
  region: ZohoRegion;
  apiPublicOrigin: string;
}

interface EditorSession {
  id: string;
  storedFileId: string;
  userId: string;
  workspaceId: string | null;
  baseObjectKey: string;
  originalName: string;
  mimeType: string;
  canEdit: boolean;
  lastSaveHash: string | null;
  lastSavedAt: Date | null;
  lastSaveError: string | null;
  expiresAt: Date;
}

function getSettings(env: NodeJS.ProcessEnv = process.env): ZohoSettings {
  const apiKey = env.ZOHO_OFFICE_INTEGRATOR_API_KEY?.trim();
  const callbackSecret = env.ZOHO_OFFICE_INTEGRATOR_CALLBACK_SECRET?.trim();
  const region = (env.ZOHO_OFFICE_INTEGRATOR_REGION?.trim() || 'com') as ZohoRegion;
  const publicApiUrl = env.ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL?.trim();
  if (!apiKey || !callbackSecret || !publicApiUrl) {
    throw new ServiceUnavailableException(
      'Zoho Office Integrator is not configured. Set its API key, callback secret, region, and public IMARA API URL.',
    );
  }
  if (!(region in REGION_HOSTS)) {
    throw new ServiceUnavailableException('ZOHO_OFFICE_INTEGRATOR_REGION is not supported.');
  }
  if (callbackSecret.length < 32) {
    throw new ServiceUnavailableException('ZOHO_OFFICE_INTEGRATOR_CALLBACK_SECRET must contain at least 32 characters.');
  }
  let publicUrl: URL;
  try {
    publicUrl = new URL(publicApiUrl);
  } catch {
    throw new ServiceUnavailableException('ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL is invalid.');
  }
  if (
    !['https:', 'http:'].includes(publicUrl.protocol)
    || (env.NODE_ENV === 'production' && publicUrl.protocol !== 'https:')
    || publicUrl.username
    || publicUrl.password
    || publicUrl.search
    || publicUrl.hash
    || publicUrl.pathname !== '/'
  ) {
    throw new ServiceUnavailableException('ZOHO_OFFICE_INTEGRATOR_PUBLIC_API_URL must be a public HTTPS origin in production.');
  }
  return { apiKey, callbackSecret, region, apiPublicOrigin: publicUrl.origin };
}

function extensionOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase();
}

function signCallback(sessionId: string, expiresAt: Date, secret: string): string {
  return createHmac('sha256', secret).update(`${sessionId}\n${expiresAt.getTime()}`).digest('hex');
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function validateEditorUrl(candidate: string): string {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new BadGatewayException('Zoho returned an invalid editor URL.');
  }
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || url.hash
    || !/(?:^|\.)zoho\.(?:com(?:\.[a-z]{2})?|eu|in|jp|sa|ca)$|(?:^|\.)office-integrator\.(?:com(?:\.[a-z]{2})?|eu|in|jp|sa|ca)$/i.test(url.hostname)
  ) {
    throw new BadGatewayException('Zoho returned an untrusted editor URL.');
  }
  return url.toString();
}

function responseEditorUrl(product: ZohoProduct, responseBody: string): string {
  if (product === 'sheet') {
    const match = /^RESULT=TRUE\s+URL=(https:\/\/\S+)$/m.exec(responseBody.trim());
    if (!match) throw new BadGatewayException('Zoho could not initialize this spreadsheet.');
    return validateEditorUrl(match[1]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseBody);
  } catch {
    throw new BadGatewayException('Zoho returned an invalid editor response.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadGatewayException('Zoho returned an invalid editor response.');
  }
  const body = parsed as Record<string, unknown>;
  const candidate = body.document_url ?? body.documentUrl ?? body.url;
  if (typeof candidate !== 'string') {
    if ('error' in body || 'error_code' in body || 'error_message' in body || 'message' in body) {
      throw new BadGatewayException('Zoho could not initialize this document. Verify the credentials, region, account, and supported format.');
    }
    throw new BadGatewayException('Zoho returned an invalid editor URL.');
  }
  return validateEditorUrl(candidate);
}

function zohoErrorDetails(responseBody: string, apiKey: string, documentName: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseBody);
  } catch {
    return 'details=unavailable';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return 'details=unavailable';
  }

  const body = parsed as Record<string, unknown>;
  const rawCode = body.error_code ?? body.code;
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : '';
  const details = /^[A-Za-z0-9_-]{1,64}$/.test(code) ? [`code=${code}`] : [];
  const rawMessage = body.error_message ?? body.message ?? body.error_description;
  if (typeof rawMessage === 'string') {
    let message = rawMessage;
    if (apiKey) message = message.replaceAll(apiKey, '[redacted]');
    if (documentName) message = message.replaceAll(documentName, '[document]');
    message = message
      .replace(/https?:\/\/[^\s"'<>]+/gi, '[url]')
      .replace(/\b(api[_ -]?key|signature|token|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
      .replace(/[\r\n\t]+/g, ' ')
      .slice(0, 180);
    if (message) details.push(`message=${JSON.stringify(message)}`);
  }
  return details.length ? details.join(' ') : 'details=unavailable';
}

@Injectable()
export class ZohoOfficeService {
  private readonly logger = new Logger(ZohoOfficeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly personalStorage: StorageService,
    private readonly workspaceStorage: WorkspaceStorageService,
  ) {}

  async personalSession(userId: string, fileId: string) {
    const file = await this.personalStorage.getZohoOfficeDocument(userId, fileId);
    return this.createSession({
      fileId: file.id,
      userId,
      workspaceId: null,
      objectKey: file.objectKey,
      name: file.originalName,
      mimeType: file.mimeType,
      canEdit: true,
    });
  }

  async workspaceSession(workspaceId: string, userId: string, fileId: string) {
    const file = await this.workspaceStorage.getZohoOfficeDocument(workspaceId, userId, fileId);
    return this.createSession({
      fileId: file.id,
      userId,
      workspaceId,
      objectKey: file.objectKey,
      name: file.originalName,
      mimeType: file.mimeType,
      canEdit: file.canEdit,
    });
  }

  private async createSession(input: {
    fileId: string;
    userId: string;
    workspaceId: string | null;
    objectKey: string;
    name: string;
    mimeType: string;
    canEdit: boolean;
  }) {
    let settings: ZohoSettings;
    try {
      settings = getSettings();
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        this.logger.error(`Zoho Office Integrator configuration error: ${error.message}`);
      }
      throw error;
    }
    const extension = extensionOf(input.name);
    const product = FORMAT_PRODUCTS[extension];
    if (!product) throw new BadRequestException('This file format is not supported by Zoho Office Integrator.');
    const file = await this.prisma.storedFile.findFirst({
      where: {
        id: input.fileId,
        objectKey: input.objectKey,
        workspaceId: input.workspaceId,
        ...(!input.workspaceId ? { userId: input.userId } : {}),
        status: 'READY',
        deletedAt: null,
        eventId: null,
      },
      select: { sizeBytes: true },
    });
    if (!file) throw new NotFoundException('File not found');
    if (file.sizeBytes > BigInt(MAX_ZOHO_DOCUMENT_BYTES)) {
      throw new BadRequestException('Zoho Office Integrator supports documents up to 10 MB in IMARA.');
    }

    await this.prisma.zohoOfficeEditorSession.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const documentExpiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const session = await this.prisma.zohoOfficeEditorSession.create({
      data: {
        id: sessionId,
        storedFileId: input.fileId,
        userId: input.userId,
        workspaceId: input.workspaceId,
        baseObjectKey: input.objectKey,
        originalName: input.name,
        mimeType: input.mimeType,
        canEdit: input.canEdit,
        expiresAt,
      },
    });
    const documentUrl = new URL(
      `/api/v1/zoho-office/document/${sessionId}?expires=${documentExpiresAt.getTime()}&signature=${signCallback(sessionId, documentExpiresAt, settings.callbackSecret)}`,
      settings.apiPublicOrigin,
    ).toString();
    const callbackUrl = new URL(
      `${CALLBACK_PATH}/${sessionId}?expires=${expiresAt.getTime()}&signature=${signCallback(sessionId, expiresAt, settings.callbackSecret)}`,
      settings.apiPublicOrigin,
    ).toString();
    const editorUrl = await this.openWithZoho({
      product,
      extension,
      documentUrl,
      callbackUrl,
      sessionId,
      name: input.name,
      canEdit: input.canEdit,
      settings,
    });
    return {
      sessionId: session.id,
      editorUrl,
      documentName: input.name,
      format: extension,
      canEdit: input.canEdit,
      expiresAt: expiresAt.toISOString(),
    };
  }

  private async openWithZoho(input: {
    product: ZohoProduct;
    extension: string;
    documentUrl: string;
    callbackUrl: string;
    sessionId: string;
    name: string;
    canEdit: boolean;
    settings: ZohoSettings;
  }): Promise<string> {
    const hosts = REGION_HOSTS[input.settings.region];
    const form = new FormData();
    form.append('url', input.documentUrl);
    let endpoint: string;
    if (input.product === 'sheet') {
      form.append('mode', input.canEdit ? 'normaledit' : 'view');
      form.append('format', input.extension);
      form.append('id', input.sessionId);
      if (input.canEdit) form.append('saveurl', input.callbackUrl);
      endpoint = `${hosts.sheet}/sheet/remotedoc.im`;
    } else {
      const callbackSettings = input.product === 'pdfeditor'
        ? { save_url: input.callbackUrl, save_format: 'pdf' }
        : input.canEdit
          ? { save_url: input.callbackUrl, save_format: input.extension }
          : undefined;
      form.append('document_info', JSON.stringify({
        document_id: input.sessionId,
        document_name: input.name,
      }));
      form.append('permissions', JSON.stringify({
        'document.edit': input.canEdit,
        'document.export': true,
        'document.print': true,
      }));
      if (callbackSettings) form.append('callback_settings', JSON.stringify(callbackSettings));
      if (input.product === 'writer') {
        endpoint = `${hosts.api}/writer/officeapi/v1/${input.canEdit ? 'documents' : 'document/preview'}`;
      } else if (input.product === 'show') {
        endpoint = `${hosts.api}/show/officeapi/v1/presentation`;
      } else {
        endpoint = `${hosts.api}/pdfeditor/officeapi/v1/pdf`;
      }
    }
    const requestUrl = new URL(endpoint);
    requestUrl.searchParams.set('apikey', input.settings.apiKey);
    let response: Response;
    let body: string;
    try {
      response = await fetch(requestUrl, {
        method: 'POST',
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      body = await response.text();
    } catch (error) {
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(`Zoho Office Integrator request failed: error=${errorName}`);
      throw new ServiceUnavailableException('Zoho Office Integrator is temporarily unavailable.');
    }
    if (!response.ok) {
      const details = zohoErrorDetails(body, input.settings.apiKey, input.name);
      this.logger.error(`Zoho Office Integrator request failed: status=${response.status} ${details}`);
      throw new ServiceUnavailableException(
        response.status === 401 || response.status === 403
          ? 'Zoho Office Integrator rejected the configured credentials or account.'
          : 'Zoho Office Integrator could not open this document.',
      );
    }
    return responseEditorUrl(input.product, body);
  }

  async document(sessionId: string, expires: string, signature: string) {
    const settings = getSettings();
    const expiresAt = Number(expires);
    if (
      !Number.isSafeInteger(expiresAt)
      || expiresAt <= Date.now()
      || expiresAt > Date.now() + 15 * 60 * 1000 + 5_000
      || !/^[a-f0-9]{64}$/i.test(signature)
      || !safeEqual(signature, signCallback(sessionId, new Date(expiresAt), settings.callbackSecret))
    ) {
      throw new UnauthorizedException('The Zoho document URL has expired or is invalid.');
    }
    const session = await this.prisma.zohoOfficeEditorSession.findFirst({
      where: { id: sessionId, expiresAt: { gt: new Date() } },
    });
    if (!session) throw new NotFoundException('Zoho editor session not found.');
    return session.workspaceId
      ? this.workspaceStorage.downloadZohoOfficeDocument(
        session.workspaceId,
        session.userId,
        session.storedFileId,
        session.baseObjectKey,
      )
      : this.personalStorage.downloadZohoOfficeDocument(
        session.userId,
        session.storedFileId,
        session.baseObjectKey,
      );
  }

  async sessionStatus(userId: string, sessionId: string) {
    const session = await this.prisma.zohoOfficeEditorSession.findFirst({
      where: { id: sessionId, userId, expiresAt: { gt: new Date() } },
    });
    if (!session) throw new NotFoundException('Zoho editor session not found.');
    const current = await this.prisma.storedFile.findFirst({
      where: {
        id: session.storedFileId,
        workspaceId: session.workspaceId,
        ...(!session.workspaceId ? { userId } : {}),
        status: 'READY',
        deletedAt: null,
        eventId: null,
      },
      select: { objectKey: true },
    });
    if (!current) throw new NotFoundException('Zoho editor session file not found.');
    if (current.objectKey !== session.baseObjectKey) {
      throw new ConflictException('The document changed or is no longer available. Reopen it to continue editing.');
    }
    return {
      status: session.lastSavedAt ? 'saved' : 'editing',
      lastSavedAt: session.lastSavedAt?.toISOString() ?? null,
      canEdit: session.canEdit,
      saveError: session.lastSaveError,
    };
  }

  async saveCallback(
    sessionId: string,
    expires: string,
    signature: string,
    uploads: Express.Multer.File[] = [],
    rawFields?: unknown,
  ) {
    const session = await this.authorizedCallbackSession(sessionId, expires, signature);
    if (!session.canEdit) throw new ForbiddenException('This editor session is read-only.');
    if (rawFields && typeof rawFields === 'object' && !Array.isArray(rawFields)) {
      const fields = rawFields as Record<string, unknown>;
      for (const field of ['id', 'session_id']) {
        if (fields[field] !== undefined && String(fields[field]) !== session.id) {
          throw new UnauthorizedException('Zoho returned an invalid editor session identifier.');
        }
      }
    }
    if (uploads.length !== 1 || !Buffer.isBuffer(uploads[0].buffer)) {
      throw new BadRequestException('Zoho did not return a valid edited document.');
    }
    const uploaded = uploads[0];
    if (uploaded.size < 1 || uploaded.size > MAX_ZOHO_DOCUMENT_BYTES) {
      throw new BadRequestException('The edited document must be between 1 byte and 10 MB.');
    }
    const extension = extensionOf(session.originalName);
    const mimeType = MIME_TYPES[extension];
    if (!mimeType) throw new BadRequestException('Unsupported Zoho document format.');
    const contentHash = createHash('sha256').update(uploaded.buffer).digest('hex');
    const current = await this.prisma.storedFile.findFirst({
      where: {
        id: session.storedFileId,
        workspaceId: session.workspaceId,
        ...(!session.workspaceId ? { userId: session.userId } : {}),
        status: 'READY',
        deletedAt: null,
        eventId: null,
      },
      select: { objectKey: true, contentHash: true },
    });
    if (!current || current.objectKey !== session.baseObjectKey) {
      if (current?.contentHash === contentHash && session.lastSaveHash === contentHash) return { status: 'saved' };
      await this.prisma.zohoOfficeEditorSession.updateMany({
        where: { id: session.id },
        data: { lastSaveError: 'The document changed during editing. Reopen the latest version before saving.' },
      });
      throw new ConflictException('The document changed during editing. Reopen the latest version before saving.');
    }
    if (current.contentHash === contentHash && session.lastSaveHash === contentHash) return { status: 'saved' };

    const replacement: UploadInput = {
      buffer: uploaded.buffer,
      originalname: session.originalName,
      mimetype: mimeType,
      size: uploaded.size,
    };
    try {
      if (session.workspaceId) {
        await this.workspaceStorage.replaceContent(
          session.workspaceId,
          session.userId,
          session.storedFileId,
          replacement,
          'Edited in Zoho Office Integrator',
          fileEtag(session.baseObjectKey),
        );
      } else {
        await this.personalStorage.replaceContent(
          session.userId,
          session.storedFileId,
          replacement,
          'Edited in Zoho Office Integrator',
          fileEtag(session.baseObjectKey),
        );
      }
      const currentFile = await this.prisma.storedFile.findFirst({
        where: {
          id: session.storedFileId,
          workspaceId: session.workspaceId,
          ...(!session.workspaceId ? { userId: session.userId } : {}),
          status: 'READY',
          deletedAt: null,
          eventId: null,
          contentHash,
        },
        select: { objectKey: true },
      });
      if (!currentFile) throw new ConflictException('The document changed while saving. Reopen the latest version.');
      const updated = await this.prisma.zohoOfficeEditorSession.updateMany({
        where: { id: session.id, baseObjectKey: session.baseObjectKey, expiresAt: { gt: new Date() } },
        data: {
          baseObjectKey: currentFile.objectKey,
          lastSaveHash: contentHash,
          lastSavedAt: new Date(),
          lastSaveError: null,
        },
      });
      if (!updated.count) throw new ConflictException('The editor session changed while saving. Reopen the document.');
      return { status: 'saved' };
    } catch (error) {
      const latest = await this.prisma.zohoOfficeEditorSession.findUnique({
        where: { id: session.id },
        select: { baseObjectKey: true, lastSaveHash: true },
      });
      const latestFile = await this.prisma.storedFile.findFirst({
        where: {
          id: session.storedFileId,
          workspaceId: session.workspaceId,
          ...(!session.workspaceId ? { userId: session.userId } : {}),
          status: 'READY',
          deletedAt: null,
          eventId: null,
        },
        select: { objectKey: true, contentHash: true },
      });
      if (latest?.lastSaveHash === contentHash && latestFile?.contentHash === contentHash) return { status: 'saved' };
      await this.prisma.zohoOfficeEditorSession.updateMany({
        where: { id: session.id },
        data: { lastSaveError: 'Zoho could not save this version to IMARA. Retry after resolving the conflict.' },
      });
      throw error;
    }
  }

  private async authorizedCallbackSession(sessionId: string, expires: string, signature: string): Promise<EditorSession> {
    const settings = getSettings();
    const expiresAt = Number(expires);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || !/^[a-f0-9]{64}$/i.test(signature)) {
      throw new UnauthorizedException('The Zoho document URL has expired or is invalid.');
    }
    if (!safeEqual(signature, signCallback(sessionId, new Date(expiresAt), settings.callbackSecret))) {
      throw new UnauthorizedException('Invalid Zoho document authorization.');
    }
    const session = await this.prisma.zohoOfficeEditorSession.findFirst({
      where: { id: sessionId, expiresAt: new Date(expiresAt) },
    });
    if (session && session.expiresAt <= new Date()) throw new NotFoundException('Zoho editor session not found.');
    if (!session) throw new NotFoundException('Zoho editor session not found.');
    return session;
  }
}
