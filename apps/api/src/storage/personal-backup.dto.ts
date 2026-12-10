import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class PersonalBackupSelectionQueryDto {
  @Transform(({ value }) => value === undefined ? undefined : Number(value))
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsUUID('4')
  fileCursor?: string;

  @IsOptional()
  @IsUUID('4')
  folderCursor?: string;
}

export class CreatePersonalBackupDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  fileIds?: string[];
}

export class RestorePersonalBackupDto {
  @IsArray()
  @ArrayMaxSize(25)
  @IsUUID('4', { each: true })
  fileIds!: string[];

  @IsOptional()
  @IsUUID('4')
  destinationFolderId?: string | null;
}

export class UpdatePersonalBackupSettingsDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['manual', 'automatic'])
  mode?: 'manual' | 'automatic';

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['daily', 'weekly', 'monthly'])
  frequency?: 'daily' | 'weekly' | 'monthly';

  @ValidateIf((_object, value) => value !== undefined)
  @IsInt()
  @Min(7)
  @Max(365)
  retentionDays?: number;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  includeFileTypes?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  includeFolderIds?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  includeFileIds?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  notificationsEnabled?: boolean;
}
