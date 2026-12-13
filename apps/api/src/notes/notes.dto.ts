import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEmpty, IsEnum, IsInt, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, ValidateIf,
} from 'class-validator';
import { PersonalTaskStatus, TaskUrgency } from '@prisma/client';

function trimString({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim() : value;
}

export class CreateNoteDto {
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title!: string;

  @Transform(trimString)
  @IsString()
  @MaxLength(20000)
  @Matches(/\S/, { message: 'Body cannot be empty' })
  body!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isFavorite?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isPinned?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isArchived?: boolean;

  @IsEmpty({ message: 'deletedAt can only be null when creating a note' })
  deletedAt?: null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  fileIds?: string[];
}

export class UpdateNoteDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title?: string;

  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(20000)
  @Matches(/\S/, { message: 'Body cannot be empty' })
  body?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isFavorite?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isPinned?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isArchived?: boolean;

  @IsEmpty({ message: 'Set deletedAt to null to restore a note; use DELETE to move it to trash' })
  deletedAt?: null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  fileIds?: string[];
}

export class CreatePersonalTaskDto {
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  description?: string | null;

  @IsOptional()
  @IsEnum(PersonalTaskStatus)
  status?: PersonalTaskStatus;

  @ValidateIf((_object, value) => value !== undefined)
  @IsEnum(TaskUrgency)
  urgency?: TaskUrgency;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  progress?: number;

  @IsOptional()
  @IsDateString()
  dueAt?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  emailReminderEnabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  fileIds?: string[];
}

export class UpdatePersonalTaskDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  description?: string | null;

  @IsOptional()
  @IsEnum(PersonalTaskStatus)
  status?: PersonalTaskStatus;

  @ValidateIf((_object, value) => value !== undefined)
  @IsEnum(TaskUrgency)
  urgency?: TaskUrgency;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  progress?: number;

  @IsOptional()
  @IsDateString()
  dueAt?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  emailReminderEnabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  fileIds?: string[];
}

export class ListNotesQueryDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(200)
  search?: string;

  /** Select the trash view; mutually exclusive with archived. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean()
  trash?: boolean;

  /** Select archived notes; mutually exclusive with trash. */
  @IsOptional()
  @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean()
  archived?: boolean;
}

export class PermanentDeleteNoteQueryDto {
  @IsOptional()
  @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean()
  permanent?: boolean;
}
