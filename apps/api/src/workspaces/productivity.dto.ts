import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEmpty, IsEnum, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min,
  ValidateIf,
} from 'class-validator';
import { TaskUrgency, WorkspaceTaskStatus } from '@prisma/client';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

abstract class AttachmentsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  fileIds?: string[];
}

export class CreateWorkspaceNoteDto extends AttachmentsDto {
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title!: string;

  @IsString()
  @Length(1, 50000)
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
}

export class UpdateWorkspaceNoteDto extends AttachmentsDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title?: string;

  @IsOptional()
  @IsString()
  @Length(1, 50000)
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
}

export class ListWorkspaceNotesQueryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(0, 200)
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

export class PermanentDeleteWorkspaceNoteQueryDto {
  @IsOptional()
  @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean()
  permanent?: boolean;
}

export class CreateWorkspaceTaskDto extends AttachmentsDto {
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title!: string;

  @IsOptional()
  @IsString()
  @Length(0, 10000)
  description?: string;

  @IsOptional()
  @IsUUID('4')
  assigneeUserId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  progress?: number;

  @IsOptional()
  @IsEnum(WorkspaceTaskStatus)
  status?: WorkspaceTaskStatus;

  @ValidateIf((_object, value) => value !== undefined)
  @IsEnum(TaskUrgency)
  urgency?: TaskUrgency;

  @IsOptional()
  @IsDateString()
  dueAt?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  emailReminderEnabled?: boolean;
}

export class UpdateWorkspaceTaskDto extends AttachmentsDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  @Matches(/\S/, { message: 'Title cannot be empty' })
  title?: string;

  @IsOptional()
  @IsString()
  @Length(0, 10000)
  description?: string | null;

  @IsOptional()
  @IsUUID('4')
  assigneeUserId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  progress?: number;

  @IsOptional()
  @IsEnum(WorkspaceTaskStatus)
  status?: WorkspaceTaskStatus;

  @ValidateIf((_object, value) => value !== undefined)
  @IsEnum(TaskUrgency)
  urgency?: TaskUrgency;

  @IsOptional()
  @IsDateString()
  dueAt?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  emailReminderEnabled?: boolean;
}
