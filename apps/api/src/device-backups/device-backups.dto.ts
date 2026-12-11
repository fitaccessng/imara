import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { DeviceBackupAssetCategory } from '@prisma/client';

export enum DeviceBackupPlatformInput {
  ANDROID = 'ANDROID',
  IOS = 'IOS',
}

export class DeviceBackupAssetDto {
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  deviceId!: string;

  @IsEnum(DeviceBackupPlatformInput)
  platform!: DeviceBackupPlatformInput;

  @IsString()
  @MaxLength(255)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  sourceAssetId!: string;

  @IsString()
  @MaxLength(255)
  originalName!: string;

  @IsString()
  @MaxLength(255)
  @Matches(/^[!#$&'^_.`|~0-9A-Za-z+-]+\/[!#$&'^_.`|~0-9A-Za-z+-]+$/)
  mimeType!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;

  @IsString()
  @Matches(/^\d+$/)
  sizeBytes!: string;

  @IsEnum(DeviceBackupAssetCategory)
  category!: DeviceBackupAssetCategory;

  @IsOptional()
  @IsString()
  @MaxLength(16_384)
  metadata?: string;
}

export class DeviceBackupProgressDto extends DeviceBackupAssetDto {
  @IsInt()
  @Min(0)
  @Max(99)
  progressPercent!: number;
}

export class DeviceBackupFailureDto {
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  deviceId!: string;

  @IsEnum(DeviceBackupPlatformInput)
  platform!: DeviceBackupPlatformInput;

  @IsString()
  @MaxLength(255)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  sourceAssetId!: string;
}

export class DeviceBackupReconcileItemDto {
  @IsString()
  @MaxLength(255)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  sourceAssetId!: string;

  @IsString()
  @Matches(/^[a-f0-9]{64}$/i)
  sha256!: string;

  @IsString()
  @MaxLength(255)
  originalName!: string;

  @IsString()
  @MaxLength(255)
  @Matches(/^[!#$&'^_.`|~0-9A-Za-z+-]+\/[!#$&'^_.`|~0-9A-Za-z+-]+$/)
  mimeType!: string;

  @IsString()
  @Matches(/^\d+$/)
  sizeBytes!: string;

  @IsEnum(DeviceBackupAssetCategory)
  category!: DeviceBackupAssetCategory;

  @IsOptional()
  @IsString()
  @MaxLength(16_384)
  metadata?: string;
}

export class ReconcileDeviceBackupDto {
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  deviceId!: string;

  @IsEnum(DeviceBackupPlatformInput)
  platform!: DeviceBackupPlatformInput;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => DeviceBackupReconcileItemDto)
  assets!: DeviceBackupReconcileItemDto[];
}

export class UpdateDeviceBackupSettingsDto {
  @IsBoolean()
  paused!: boolean;
}

export class DeviceBackupHistoryQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(36)
  cursor?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  limit?: string;
}
