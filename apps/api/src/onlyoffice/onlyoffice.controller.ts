import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { VaultPlaintextGuard } from '../storage/vault-plaintext.guard';
import { OnlyOfficeService } from './onlyoffice.service';

@Controller()
export class OnlyOfficeController {
  constructor(private readonly onlyOffice: OnlyOfficeService) {}

  @Get('files/:fileId/onlyoffice-config')
  @UseGuards(SessionGuard, VaultPlaintextGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  personalConfig(
    @Req() req: AuthenticatedRequest,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    return this.onlyOffice.personalConfig(req.auth.userId, fileId);
  }

  @Get('workspaces/:workspaceId/files/:fileId/onlyoffice-config')
  @UseGuards(SessionGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  workspaceConfig(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', new ParseUUIDPipe({ version: '4' })) workspaceId: string,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    return this.onlyOffice.workspaceConfig(workspaceId, req.auth.userId, fileId);
  }

  @Get('onlyoffice/download/:sessionId')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async download(
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Query('token') token: string,
    @Res() response: Response,
  ) {
    const file = await this.onlyOffice.download(sessionId, token);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    file.body.pipe(response);
  }

  @Post('onlyoffice/callback')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  callback(
    @Body() body: unknown,
    @Headers('authorization') authorization: string | undefined,
  ) {
    const bodyToken = body && typeof body === 'object' && !Array.isArray(body)
      && typeof (body as { token?: unknown }).token === 'string'
      ? (body as { token: string }).token
      : undefined;
    return this.onlyOffice.callback(body, authorization, bodyToken);
  }
}
