import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { CreateDeviceBackupUploadDto, CheckDeviceBackupHashDto } from './device-backup.dto';
import { DeviceBackupService } from './device-backup.service';
import { TempUploadInterceptor } from './temp-upload.interceptor';
import type { UploadInput } from './storage.service';
import { VaultPlaintextGuard } from './vault-plaintext.guard';

const MAX_BACKUP_PART_BYTES = 8 * 1024 * 1024;

@Controller('files/backup')
@UseGuards(SessionGuard, VaultPlaintextGuard)
export class DeviceBackupController {
  constructor(private readonly backups: DeviceBackupService) {}

  @Post('check')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  checkHash(@Req() req: AuthenticatedRequest, @Body() dto: CheckDeviceBackupHashDto) {
    return this.backups.checkHash(req.auth.userId, dto.sha256);
  }

  @Post('uploads')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  createUpload(@Req() req: AuthenticatedRequest, @Body() dto: CreateDeviceBackupUploadDto) {
    return this.backups.createUpload(req.auth.userId, dto);
  }

  @Get('uploads/:sessionId')
  getUpload(
    @Req() req: AuthenticatedRequest,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.backups.getUpload(req.auth.userId, sessionId);
  }

  @Put('uploads/:sessionId/parts/:partNumber')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor(MAX_BACKUP_PART_BYTES))
  uploadPart(
    @Req() req: AuthenticatedRequest,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Param('partNumber', ParseIntPipe) partNumber: number,
    @UploadedFile() file: UploadInput,
  ) {
    return this.backups.uploadPart(req.auth.userId, sessionId, partNumber, file);
  }

  @Post('uploads/:sessionId/complete')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  completeUpload(
    @Req() req: AuthenticatedRequest,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.backups.completeUpload(req.auth.userId, sessionId);
  }

  @Delete('uploads/:sessionId')
  @HttpCode(HttpStatus.OK)
  cancelUpload(
    @Req() req: AuthenticatedRequest,
    @Param('sessionId', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.backups.cancelUpload(req.auth.userId, sessionId);
  }
}
