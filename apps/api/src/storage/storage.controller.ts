import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { AuthenticatedRequest } from '../auth/auth.types';
import { SessionGuard } from '../auth/session.guard';
import { CreateFolderDto, MoveFolderDto, RenameFileDto, RenameFolderDto, ReplaceFileContentDto, SearchFilesDto, SetOcrTextDto, UpdateFavoriteDto, UpdateFileExpiryDto, UpdateFileOrganizationDto, UploadFileDto } from './storage.dto';
import { StorageService, type UploadInput } from './storage.service';
import { TempUploadInterceptor } from './temp-upload.interceptor';
import { VaultPlaintextGuard } from './vault-plaintext.guard';

@Controller()
@UseGuards(SessionGuard, VaultPlaintextGuard)
export class StorageController {
  constructor(private readonly storage: StorageService) {}

  @Get('files')
  listFiles(
    @Req() req: AuthenticatedRequest,
    @Query('folderId', new ParseUUIDPipe({ version: '4', optional: true })) folderId?: string,
  ) {
    return this.storage.list(req.auth.userId, folderId);
  }

  @Get('files/unindexed')
  listUnindexedFiles(@Req() req: AuthenticatedRequest) {
    return this.storage.listUnindexed(req.auth.userId);
  }

  @Get('search')
  searchFiles(@Req() req: AuthenticatedRequest, @Query() dto: SearchFilesDto) {
    return this.storage.search(req.auth.userId, dto.q);
  }

  @Get('files/favorites')
  listFavorites(@Req() req: AuthenticatedRequest) {
    return this.storage.listFavorites(req.auth.userId);
  }

  @Get('folders/favorites')
  listFolderFavorites(@Req() req: AuthenticatedRequest) {
    return this.storage.listFolderFavorites(req.auth.userId);
  }

  @Get('files/smart-library')
  smartLibrary(@Req() req: AuthenticatedRequest) {
    return this.storage.smartLibrary(req.auth.userId);
  }

  @Get('files/duplicates')
  duplicateFiles(@Req() req: AuthenticatedRequest) {
    return this.storage.duplicateGroups(req.auth.userId);
  }

  @Patch('files/:id/organization')
  updateOrganization(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateFileOrganizationDto,
  ) {
    return this.storage.updateOrganization(req.auth.userId, id, dto);
  }

  @Patch('files/:id')
  renameFile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: RenameFileDto,
  ) {
    return this.storage.renameFile(req.auth.userId, id, dto.name);
  }

  @Patch('files/:id/expiry')
  updateExpiry(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateFileExpiryDto,
  ) {
    return this.storage.updateExpiry(req.auth.userId, id, dto.expiresAt);
  }

  @Put('files/:id/ocr-text')
  setOcrText(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SetOcrTextDto,
  ) {
    return this.storage.setOcrText(req.auth.userId, id, dto.text);
  }

  @Get('files/trash')
  listTrash(@Req() req: AuthenticatedRequest) {
    return this.storage.listTrash(req.auth.userId);
  }

  @Patch('files/:id/favorite')
  setFavorite(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateFavoriteDto,
  ) {
    return this.storage.setFavorite(req.auth.userId, id, dto.isFavorite);
  }

  @Patch('folders/:id/favorite')
  setFolderFavorite(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateFavoriteDto,
  ) {
    return this.storage.setFolderFavorite(req.auth.userId, id, dto.isFavorite);
  }

  @Post('files/:id/restore')
  restoreFile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.storage.restoreFile(req.auth.userId, id);
  }

  @Get('files/:id/versions')
  listFileVersions(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.storage.listVersions(req.auth.userId, id);
  }

  @Post('files/:id/versions/:versionId/restore')
  restoreFileVersion(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('versionId', new ParseUUIDPipe({ version: '4' })) versionId: string,
  ) {
    return this.storage.restoreVersion(req.auth.userId, id, versionId);
  }

  @Get('files/:id/versions/:versionId/download')
  async downloadFileVersion(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('versionId', new ParseUUIDPipe({ version: '4' })) versionId: string,
    @Res() response: Response,
  ) {
    const file = await this.storage.getFileVersionContent(req.auth.userId, id, versionId);
    this.streamVersion(response, file, false);
  }

  @Get('files/:id/versions/:versionId/preview')
  async previewFileVersion(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('versionId', new ParseUUIDPipe({ version: '4' })) versionId: string,
    @Res() response: Response,
  ) {
    const file = await this.storage.getFileVersionContent(req.auth.userId, id, versionId);
    this.streamVersion(response, file, file.inline);
  }

  @Delete('files/:id/permanent')
  @HttpCode(HttpStatus.NO_CONTENT)
  permanentlyDeleteFile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.storage.permanentlyDeleteFile(req.auth.userId, id);
  }

  @Post('files')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor())
  uploadFile(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() file: UploadInput,
    @Body() dto: UploadFileDto,
  ) {
    return this.storage.upload(req.auth.userId, file, dto.folderId, undefined, undefined, undefined, false, undefined, dto.scanSourceFileId);
  }

  @Post('files/editor-drafts')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor())
  uploadEditorDraft(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() file: UploadInput,
    @Body() dto: UploadFileDto,
  ) {
    return this.storage.upload(req.auth.userId, file, dto.folderId, undefined, undefined, undefined, true, undefined, dto.scanSourceFileId);
  }

  @Post('files/scan')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor())
  uploadScannedFile(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() file: UploadInput,
    @Body() dto: UploadFileDto,
  ) {
    return this.storage.uploadScan(req.auth.userId, file, dto.folderId, dto.scanSourceFileId);
  }

  @Patch('files/:id/content')
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @UseInterceptors(TempUploadInterceptor())
  replaceFileContent(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @UploadedFile() file: UploadInput,
    @Body() dto: ReplaceFileContentDto,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.storage.replaceContent(req.auth.userId, id, file, dto.changeSummary, ifMatch)
      .then((result) => {
        response.setHeader('ETag', result.etag);
        return result;
      });
  }

  @Get('files/:id/download')
  async downloadFile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Res() response: Response,
  ) {
    const file = await this.storage.download(req.auth.userId, id);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('ETag', file.etag);
    file.body.pipe(response);
  }

  private streamVersion(
    response: Response,
    file: { body: NodeJS.ReadableStream; name: string; mimeType: string; sizeBytes: string; inline: boolean },
    inline: boolean,
  ) {
    const safeName = file.name.replace(/[\u0000-\u001f\u007f"\\]/g, '_').slice(0, 255) || 'download';
    const fallback = safeName.replace(/[^\x20-\x7e]/g, '_');
    const mimeType = inline ? file.mimeType : 'application/octet-stream';
    response.setHeader('Content-Type', mimeType);
    response.setHeader('Content-Length', file.sizeBytes);
    response.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (inline) response.setHeader('Content-Security-Policy', 'sandbox');
    file.body.on('error', () => {
      if (!response.headersSent) response.status(HttpStatus.SERVICE_UNAVAILABLE);
      response.destroy();
    });
    file.body.pipe(response);
  }

  @Delete('files/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteFile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.storage.deleteFile(req.auth.userId, id);
  }

  @Get('folders')
  listFolders(
    @Req() req: AuthenticatedRequest,
    @Query('parentFolderId', new ParseUUIDPipe({ version: '4', optional: true })) parentFolderId?: string,
  ) {
    return this.storage.listFolders(req.auth.userId, parentFolderId);
  }

  @Get('folders/tree')
  listFolderTree(@Req() req: AuthenticatedRequest) {
    return this.storage.listFolderTree(req.auth.userId);
  }

  @Get('folders/:id')
  getFolder(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.storage.getFolder(req.auth.userId, id);
  }

  @Post('folders')
  createFolder(@Req() req: AuthenticatedRequest, @Body() dto: CreateFolderDto) {
    return this.storage.createFolder(req.auth.userId, dto.name, dto.parentFolderId);
  }

  @Patch('folders/:id')
  renameFolder(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: RenameFolderDto,
  ) {
    return this.storage.renameFolder(req.auth.userId, id, dto.name);
  }

  @Post('folders/:id/move')
  moveFolder(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: MoveFolderDto,
  ) {
    return this.storage.moveFolder(req.auth.userId, id, dto.parentFolderId);
  }

  @Delete('folders/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteFolder(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.storage.deleteFolder(req.auth.userId, id);
  }
}
