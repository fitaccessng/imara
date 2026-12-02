import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Matches, MaxLength, IsOptional, Min, Max } from 'class-validator';

export class CreateFileRequestDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 120)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(2000)
  message?: string;

  @IsOptional()
  @IsUUID()
  destinationFolderId?: string;
}

export class FileRequestUploadDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  relativePath?: string;
}

export class CreateEncryptedFileRequestDto {
  @IsString()
  @Length(1, 65_536)
  encryptedTitle!: string;

  @IsOptional()
  @IsString()
  @MaxLength(65_536)
  encryptedMessage?: string;

  @IsOptional()
  @IsString()
  @MaxLength(65_536)
  encryptedFolderName?: string;

  @IsOptional()
  @IsUUID()
  destinationFolderId?: string;
}

export class EncryptedFileRequestUploadDto {
  @IsString()
  @Length(1, 65_536)
  encryptedMetadata!: string;

  @IsString()
  @Length(1, 16_384)
  encryptionNonce!: string;

  @IsString()
  @Length(1, 65_536)
  encryptedFileKeyEnvelope!: string;

  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  keyVersion!: number;
}
