import {
  AnyFilesInterceptor,
} from '@nestjs/platform-express';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  HttpCode,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { VaultPlaintextGuard } from '../storage/vault-plaintext.guard';
import { ZohoOfficeService } from './zoho-office.service';

@Controller()
export class ZohoOfficeController {
  constructor(private readonly zohoOffice: ZohoOfficeService) {}

  @Post('files/:fileId/zoho-office-session')
  @UseGuards(SessionGuard, VaultPlaintextGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  personalSession(
    @Req() req: AuthenticatedRequest,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    return this.zohoOffice.personalSession(req.auth.userId, fileId);
  }

  @Post('workspaces/:workspaceId/files/:fileId/zoho-office-session')
  @UseGuards(SessionGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  workspaceSession(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', new ParseUUIDPipe({ version: '4' })) workspaceId: string,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    return this.zohoOffice.workspaceSession(workspaceId, req.auth.userId, fileId);
  }

  @Get('zoho-office/sessions/:sessionId')
  @UseGuards(SessionGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  status(
    @Req() req: AuthenticatedRequest,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    return this.zohoOffice.sessionStatus(req.auth.userId, sessionId);
  }

  @Get('zoho-office/document/:sessionId')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async document(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Res() response: Response,
  ) {
    const file = await this.zohoOffice.document(sessionId, expires, signature);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('ETag', file.etag);
    file.body.pipe(response);
  }

  @Post('zoho-office/callback/:sessionId')
  @HttpCode(200)
  @UseInterceptors(AnyFilesInterceptor({
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 8, fieldSize: 64 * 1024 },
  }))
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  callback(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Body() fields: unknown,
    @UploadedFiles() uploads: Express.Multer.File[],
  ) {
    return this.zohoOffice.saveCallback(sessionId, expires, signature, uploads ?? [], fields);
  }
}
