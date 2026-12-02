import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  mixin,
  NestInterceptor,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { EventStatus, Plan, VaultStatus } from '@prisma/client';
import multer, { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Observable, finalize } from 'rxjs';
import { hashToken } from '../auth/token';
import { PrismaService } from '../prisma/prisma.service';
import { PlanCatalogueService } from '../subscriptions/plan-catalogue.service';
import { getPlanFileSizeException, getPlanMaxUploadBytes } from '../subscriptions/plan-entitlements';
import { getMaxUploadBytes } from './storage.service';

const MAX_PUBLIC_FORM_UPLOAD_BYTES = 5 * 1024 * 1024;
import type { Request, Response } from 'express';

function temporaryDirectory(): string {
  return path.resolve(process.env.IMARA_UPLOAD_TMP_DIR ?? path.join(os.tmpdir(), 'imara-uploads'));
}

interface RequestWithUpload extends Request {
  file?: Express.Multer.File;
  auth?: { userId: string };
}

export function TempUploadInterceptor(
  maxFileSizeBytes?: number,
  options: { allowCompletedVaultFileRequest?: boolean } = {},
) {
  @Injectable()
  class TemporaryUploadInterceptor implements NestInterceptor {
    readonly logger = new Logger(TemporaryUploadInterceptor.name);
    readonly storage = diskStorage({
      destination: (_request, _file, callback) => {
        const directory = temporaryDirectory();
        void mkdir(directory, { recursive: true, mode: 0o700 })
          .then(() => chmod(directory, 0o700))
          .then(() => callback(null, directory))
          .catch((error: Error) => callback(error, directory));
      },
      filename: (_request, _file, callback) => callback(null, `imara-${randomUUID()}.upload`),
    });

    constructor(
      readonly prisma: PrismaService,
      readonly plans: PlanCatalogueService,
    ) {}

    async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
      const request = context.switchToHttp().getRequest<RequestWithUpload>();
      const response = context.switchToHttp().getResponse<Response>();
      const plan = await this.requestPlan(request, options.allowCompletedVaultFileRequest ?? false);
      const planLimit = plan ? getPlanMaxUploadBytes(plan) : getMaxUploadBytes();
      const isPublicFormQuestionUpload = typeof request.params?.questionId === 'string'
        && typeof request.params?.token === 'string';
      const fileLimit = isPublicFormQuestionUpload
        ? Math.min(planLimit, MAX_PUBLIC_FORM_UPLOAD_BYTES)
        : planLimit;
      const effectiveFileLimit = maxFileSizeBytes
        ? Math.min(fileLimit, maxFileSizeBytes)
        : fileLimit;
      const parseMultipart = multer({
        storage: this.storage,
        limits: { fileSize: effectiveFileLimit, files: 1, fields: 20, parts: 22, fieldSize: 64 * 1024 },
      }).single('file');
      try {
        await new Promise<void>((resolve, reject) => {
          parseMultipart(request, response, (error) => error ? reject(error) : resolve());
        });
      } catch (error) {
        await this.removeTemporaryFile(request);
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          if (maxFileSizeBytes && maxFileSizeBytes <= fileLimit) {
            throw new PayloadTooLargeException(`Upload parts may not exceed ${maxFileSizeBytes} bytes.`);
          }
          if (plan) throw getPlanFileSizeException(plan);
          throw new PayloadTooLargeException({
            statusCode: 413,
            error: 'Payload Too Large',
            message: `The platform upload ceiling is ${getMaxUploadBytes() / (1024 * 1024)} MiB.`,
            maxFileSizeBytes: getMaxUploadBytes(),
          });
        }
        throw error;
      }

      return next.handle().pipe(finalize(() => {
        void this.removeTemporaryFile(request);
      }));
    }

    async removeTemporaryFile(request: RequestWithUpload): Promise<void> {
      const temporaryPath = request.file?.path;
      if (!temporaryPath) return;
      try {
        await rm(temporaryPath, { force: true });
      } catch {
        this.logger.error('Unable to remove a completed temporary upload file.');
      }
    }

    async requestPlan(request: RequestWithUpload, allowCompletedVaultFileRequest = false): Promise<Plan | null> {
      let userId = request.auth?.userId;
      const requestPath = `${request.baseUrl ?? ''}${request.path ?? ''}`;
      if (userId && requestPath.includes('/files/backup/')) {
        const vault = await this.prisma.vaultAccount.findUnique({
          where: { userId },
          select: { status: true },
        });
        if (vault?.status === VaultStatus.COMPLETE) {
          throw new ForbiddenException('Legacy device-backup uploads are disabled for completed encrypted vaults.');
        }
      }
      const fileRequestToken = request.params?.fileRequestToken;
      if (!userId && typeof fileRequestToken === 'string') {
        if (!/^[A-Za-z0-9_-]{43}$/.test(fileRequestToken)) {
          throw new NotFoundException('File request not found');
        }
        const fileRequest = await this.prisma.fileRequest.findFirst({
          where: {
            tokenHash: hashToken(fileRequestToken),
            revokedAt: null,
            creator: { accountStatus: 'ACTIVE' },
          },
          select: {
            creatorUserId: true,
            creator: { select: { vaultAccount: { select: { status: true } } } },
          },
        });
        if (!fileRequest) throw new NotFoundException('File request not found');
        const vaultStatus = fileRequest.creator.vaultAccount?.status;
        if (vaultStatus && vaultStatus !== VaultStatus.DISABLED
          && !(allowCompletedVaultFileRequest && vaultStatus === VaultStatus.COMPLETE)) {
          throw new ForbiddenException('Plaintext uploads are disabled for this encrypted file request.');
        }
        userId = fileRequest.creatorUserId;
      }
      const captureToken = request.params?.token;
      const formToken = request.params?.token;
      if (!userId && typeof formToken === 'string' && typeof request.params?.questionId === 'string') {
        const form = await this.prisma.workspaceForm.findFirst({
          where: {
            tokenHash: hashToken(formToken),
            publishedAt: { not: null },
            revokedAt: null,
          },
          select: { workspace: { select: { ownerUserId: true } } },
        });
        if (!form) throw new NotFoundException('Form not found');
        userId = form.workspace.ownerUserId;
      }
      if (!userId && typeof captureToken === 'string') {
        const event = await this.prisma.event.findFirst({
          where: {
            captureTokenHash: hashToken(captureToken),
            status: EventStatus.ACTIVE,
          },
          select: { ownerUserId: true },
        });
        userId = event?.ownerUserId;
      }
      if (!userId) return null;
      const subscription = await this.prisma.subscription.findUnique({ where: { userId } });
      return subscription ? this.plans.currentPlan(subscription) : null;
    }
  }

  return mixin(TemporaryUploadInterceptor);
}
