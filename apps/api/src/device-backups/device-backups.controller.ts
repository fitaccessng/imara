import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import type { UploadInput } from '../storage/storage.service';
import { TempUploadInterceptor } from '../storage/temp-upload.interceptor';
import { VaultPlaintextGuard } from '../storage/vault-plaintext.guard';
import {
  DeviceBackupAssetDto,
  DeviceBackupFailureDto,
  DeviceBackupHistoryQueryDto,
  DeviceBackupProgressDto,
  ReconcileDeviceBackupDto,
  UpdateDeviceBackupSettingsDto,
} from './device-backups.dto';
import { DeviceBackupsService } from './device-backups.service';

@Controller('files/device-backups')
@UseGuards(SessionGuard, VaultPlaintextGuard)
export class DeviceBackupsController {
  constructor(private readonly backups: DeviceBackupsService) {}

  @Get('dashboard')
  dashboard(@Req() req: AuthenticatedRequest) {
    return this.backups.dashboard(req.auth.userId);
  }

  @Get('settings')
  settings(@Req() req: AuthenticatedRequest) {
    return this.backups.getSettings(req.auth.userId);
  }

  @Patch('settings')
  settingsUpdate(@Req() req: AuthenticatedRequest, @Body() dto: UpdateDeviceBackupSettingsDto) {
    return this.backups.updateSettings(req.auth.userId, dto.paused);
  }

  @Get('history')
  history(@Req() req: AuthenticatedRequest, @Query() query: DeviceBackupHistoryQueryDto) {
    return this.backups.history(req.auth.userId, query.cursor, query.limit);
  }

  @Post('reconcile')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  reconcile(@Req() req: AuthenticatedRequest, @Body() dto: ReconcileDeviceBackupDto) {
    return this.backups.reconcile(req.auth.userId, dto);
  }

  @Post('progress')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  progress(@Req() req: AuthenticatedRequest, @Body() dto: DeviceBackupProgressDto) {
    return this.backups.reportProgress(req.auth.userId, dto);
  }

  @Post('failures')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  failure(@Req() req: AuthenticatedRequest, @Body() dto: DeviceBackupFailureDto) {
    return this.backups.reportFailure(req.auth.userId, dto);
  }

  @Post('assets')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor())
  upload(
    @Req() req: AuthenticatedRequest,
    @Body() dto: DeviceBackupAssetDto,
    @UploadedFile() file: UploadInput,
  ) {
    return this.backups.register(req.auth.userId, dto, file);
  }
}
