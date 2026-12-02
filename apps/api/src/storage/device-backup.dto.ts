import { IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class CheckDeviceBackupHashDto {
  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;
}

export class CreateDeviceBackupUploadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^[!#$&'^_.`|~0-9A-Za-z+-]+\/[!#$&'^_.`|~0-9A-Za-z+-]+$/)
  @MaxLength(255)
  mimeType!: string;

  @IsInt()
  @Min(0)
  @Max(500 * 1024 * 1024)
  sizeBytes!: number;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  idempotencyKey?: string;
}
