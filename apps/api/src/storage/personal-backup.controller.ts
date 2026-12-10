import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { VaultPlaintextGuard } from './vault-plaintext.guard';
import {
  CreatePersonalBackupDto,
  PersonalBackupSelectionQueryDto,
  RestorePersonalBackupDto,
  UpdatePersonalBackupSettingsDto,
} from './personal-backup.dto';
import { PersonalBackupService } from './personal-backup.service';

@Controller('files/backups')
@UseGuards(SessionGuard, VaultPlaintextGuard)
export class PersonalBackupController {
  constructor(private readonly backups: PersonalBackupService) {}

  @Get('dashboard')
  dashboard(@Req() req: AuthenticatedRequest) {
    return this.backups.dashboard(req.auth.userId);
  }

  @Get('settings')
  getSettings(@Req() req: AuthenticatedRequest) {
    return this.backups.getSettings(req.auth.userId);
  }

  @Patch('settings')
  updateSettings(@Req() req: AuthenticatedRequest, @Body() dto: UpdatePersonalBackupSettingsDto) {
    return this.backups.updateSettings(req.auth.userId, dto);
  }

  @Get('selection')
  selection(@Req() req: AuthenticatedRequest, @Query() query: PersonalBackupSelectionQueryDto) {
    return this.backups.selection(req.auth.userId, query);
  }

  @Get()
  list(@Req() req: AuthenticatedRequest) {
    return this.backups.list(req.auth.userId);
  }

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreatePersonalBackupDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    if (idempotencyKey && (idempotencyKey.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(idempotencyKey))) {
      throw new BadRequestException('Idempotency-Key must be at most 128 safe characters.');
    }
    return this.backups.create(req.auth.userId, dto, idempotencyKey);
  }

  @Get(':id/files/:itemId/download')
  async download(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('itemId', new ParseUUIDPipe({ version: '4' })) itemId: string,
    @Res() response: Response,
  ) {
    const file = await this.backups.download(req.auth.userId, id, itemId);
    const safeName = file.name.replace(/[\u0000-\u001f\u007f"\\]/g, '_').slice(0, 255) || 'download';
    const fallback = safeName.replace(/[^\x20-\x7e]/g, '_');
    const mimeType = /^[!#$&'^_.`|~0-9a-z+-]+\/[!#$&'^_.`|~0-9a-z+-]+$/i.test(file.mimeType)
      ? file.mimeType
      : 'application/octet-stream';
    response.setHeader('Content-Type', mimeType);
    response.setHeader('Content-Length', file.sizeBytes);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    file.body.on('error', () => {
      if (!response.headersSent) response.status(HttpStatus.SERVICE_UNAVAILABLE);
      response.destroy();
    });
    file.body.pipe(response);
  }

  @Get(':id/files/:itemId/preview')
  async preview(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('itemId', new ParseUUIDPipe({ version: '4' })) itemId: string,
    @Res() response: Response,
  ) {
    const file = await this.backups.preview(req.auth.userId, id, itemId);
    const safeName = file.name.replace(/[\u0000-\u001f\u007f"\\]/g, '_').slice(0, 255) || 'preview';
    const fallback = safeName.replace(/[^\x20-\x7e]/g, '_');
    const mimeType = file.inline ? file.mimeType : 'application/octet-stream';
    response.setHeader('Content-Type', mimeType);
    response.setHeader('Content-Length', file.sizeBytes);
    response.setHeader(
      'Content-Disposition',
      `${file.inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', 'sandbox');
    file.body.on('error', () => {
      if (!response.headersSent) response.status(HttpStatus.SERVICE_UNAVAILABLE);
      response.destroy();
    });
    file.body.pipe(response);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  restore(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: RestorePersonalBackupDto,
  ) {
    return this.backups.restore(req.auth.userId, id, dto);
  }

  @Get(':id')
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.backups.detail(req.auth.userId, id);
  }
}
