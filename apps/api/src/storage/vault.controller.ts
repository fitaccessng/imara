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
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import type { UploadInput } from './storage.service';
import { TempUploadInterceptor } from './temp-upload.interceptor';
import {
  CreateEncryptedShareDto,
  CreateEncryptedFileDto,
  CreateEncryptedFolderDto,
  RegisterEncryptedFolderDto,
  RegisterVaultKeyDto,
  StartEncryptedUploadDto,
  StartVaultMigrationUploadDto,
} from './vault.dto';
import { VaultService } from './vault.service';

const MAX_VAULT_PART_BYTES = 8 * 1024 * 1024;

@Controller('vault')
@UseGuards(SessionGuard)
export class VaultController {
  constructor(private readonly vault: VaultService) {}

  @Get('status')
  status(@Req() req: AuthenticatedRequest) {
    return this.vault.status(req.auth.userId);
  }

  @Get('files')
  listFiles(@Req() req: AuthenticatedRequest) {
    return this.vault.listEncryptedFiles(req.auth.userId);
  }

  @Post('files')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor())
  createFile(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() file: UploadInput,
    @Body() dto: CreateEncryptedFileDto,
  ) {
    return this.vault.createEncryptedFile(req.auth.userId, file, dto);
  }

  @Post('uploads')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  startEncryptedUpload(@Req() req: AuthenticatedRequest, @Body() dto: StartEncryptedUploadDto) {
    return this.vault.startEncryptedUpload(req.auth.userId, dto);
  }

  @Get('uploads/:uploadId')
  getEncryptedUpload(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.vault.getUpload(req.auth.userId, uploadId);
  }

  @Put('uploads/:uploadId/parts/:partNumber')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor(MAX_VAULT_PART_BYTES))
  uploadEncryptedPart(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
    @Param('partNumber', ParseIntPipe) partNumber: number,
    @UploadedFile() file: UploadInput,
  ) {
    return this.vault.uploadPart(req.auth.userId, uploadId, partNumber, file);
  }

  @Post('uploads/:uploadId/complete')
  @HttpCode(HttpStatus.OK)
  finalizeEncryptedUpload(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.vault.finalizeFileUpload(req.auth.userId, uploadId);
  }

  @Delete('uploads/:uploadId')
  @HttpCode(HttpStatus.OK)
  cancelEncryptedUpload(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.vault.cancelFileUpload(req.auth.userId, uploadId);
  }

  @Get('files/:fileId/download')
  async downloadFile(
    @Req() req: AuthenticatedRequest,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
    @Res() response: Response,
  ) {
    const file = await this.vault.downloadEncryptedFile(req.auth.userId, fileId);
    response.setHeader('Content-Type', 'application/octet-stream');
    response.setHeader('Content-Disposition', 'attachment; filename="ciphertext"');
    response.setHeader('Content-Length', file.sizeBytes);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    file.body.pipe(response);
  }

  @Get('folders')
  listFolders(@Req() req: AuthenticatedRequest) {
    return this.vault.listEncryptedFolders(req.auth.userId);
  }

  @Post('folders')
  @HttpCode(HttpStatus.CREATED)
  createFolder(@Req() req: AuthenticatedRequest, @Body() dto: CreateEncryptedFolderDto) {
    return this.vault.createEncryptedFolder(req.auth.userId, dto);
  }

  @Put('key')
  @HttpCode(HttpStatus.OK)
  registerKey(@Req() req: AuthenticatedRequest, @Body() dto: RegisterVaultKeyDto) {
    return this.vault.registerKey(req.auth.userId, dto);
  }

  @Post('migration')
  @HttpCode(HttpStatus.OK)
  startMigration(@Req() req: AuthenticatedRequest) {
    return this.vault.startMigration(req.auth.userId);
  }

  @Put('migration/folders')
  @HttpCode(HttpStatus.OK)
  registerFolder(@Req() req: AuthenticatedRequest, @Body() dto: RegisterEncryptedFolderDto) {
    return this.vault.registerFolder(req.auth.userId, dto);
  }

  @Post('migration/uploads')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  startUpload(@Req() req: AuthenticatedRequest, @Body() dto: StartVaultMigrationUploadDto) {
    return this.vault.startFileUpload(req.auth.userId, dto);
  }

  @Get('migration/uploads/:uploadId')
  getMigrationUpload(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.vault.getUpload(req.auth.userId, uploadId);
  }

  @Put('migration/uploads/:uploadId/parts/:partNumber')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor(MAX_VAULT_PART_BYTES))
  uploadPart(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
    @Param('partNumber', ParseIntPipe) partNumber: number,
    @UploadedFile() file: UploadInput,
  ) {
    return this.vault.uploadPart(req.auth.userId, uploadId, partNumber, file);
  }

  @Post('migration/uploads/:uploadId/complete')
  @HttpCode(HttpStatus.OK)
  finalizeUpload(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.vault.finalizeFileUpload(req.auth.userId, uploadId);
  }

  @Delete('migration/uploads/:uploadId')
  @HttpCode(HttpStatus.OK)
  cancelUpload(
    @Req() req: AuthenticatedRequest,
    @Param('uploadId', new ParseUUIDPipe({ version: '4' })) uploadId: string,
  ) {
    return this.vault.cancelFileUpload(req.auth.userId, uploadId);
  }

  @Post('migration/complete')
  @HttpCode(HttpStatus.OK)
  completeMigration(@Req() req: AuthenticatedRequest) {
    return this.vault.completeMigration(req.auth.userId);
  }

  @Post('cleanup')
  @HttpCode(HttpStatus.OK)
  retryPlaintextCleanup(@Req() req: AuthenticatedRequest) {
    return this.vault.retryPlaintextObjectCleanup(req.auth.userId);
  }

  @Post('files/:fileId/shares')
  @HttpCode(HttpStatus.CREATED)
  createEncryptedShare(
    @Req() req: AuthenticatedRequest,
    @Param('fileId', new ParseUUIDPipe({ version: '4' })) fileId: string,
    @Body() dto: CreateEncryptedShareDto,
  ) {
    return this.vault.createEncryptedShare(req.auth.userId, fileId, dto);
  }
}
