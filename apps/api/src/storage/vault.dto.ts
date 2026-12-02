import { IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';

export class RegisterVaultKeyDto {
  @IsString()
  @Length(32, 16_384)
  publicKey!: string;

  @IsString()
  @Matches(/^[A-Za-z0-9._-]{1,64}$/)
  algorithm!: string;

  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  keyVersion!: number;
}

export class StartVaultMigrationUploadDto {
  @IsUUID()
  fileId!: string;

  @IsInt()
  @Min(1)
  @Max(524_288_000)
  sizeBytes!: number;

  // These are opaque client ciphertext/envelopes, not validated cryptographically.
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

export class RegisterEncryptedFolderDto {
  @IsUUID()
  folderId!: string;

  @IsString()
  @Length(1, 65_536)
  encryptedName!: string;

  @IsString()
  @Length(1, 16_384)
  encryptionNonce!: string;

  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  keyVersion!: number;
}

export class CreateEncryptedShareDto {
  @IsString()
  @Length(1, 65_536)
  encryptedKeyEnvelope!: string;
}

export class CreateEncryptedFileDto {
  @IsOptional()
  @IsUUID()
  folderId?: string;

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

export class StartEncryptedUploadDto {
  @IsOptional()
  @IsUUID()
  folderId?: string;

  @IsInt()
  @Min(1)
  @Max(524_288_000)
  sizeBytes!: number;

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

export class CreateEncryptedFolderDto {
  @IsOptional()
  @IsUUID()
  parentFolderId?: string;

  @IsString()
  @Length(1, 65_536)
  encryptedName!: string;

  @IsString()
  @Length(1, 16_384)
  encryptionNonce!: string;

  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  keyVersion!: number;
}
