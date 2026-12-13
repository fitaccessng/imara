import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PersonalTaskStatus, StoredFileStatus, TaskUrgency } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateNoteDto, CreatePersonalTaskDto, UpdateNoteDto, UpdatePersonalTaskDto } from './notes.dto';
import { sanitizeNoteContent } from './note-content';

const fileSelect = { id: true, originalName: true, mimeType: true, sizeBytes: true } as const;
const attachmentFilter = {
  file: { is: { status: StoredFileStatus.READY, deletedAt: null, workspaceId: null, eventId: null, fileRequestId: null } },
} as const;
const noteInclude = { attachments: { where: attachmentFilter, include: { file: { select: fileSelect } } } } as const;
const taskInclude = { attachments: { where: attachmentFilter, include: { file: { select: fileSelect } } } } as const;

@Injectable()
export class NotesService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertPersonalFiles(userId: string, fileIds?: string[]) {
    const ids = [...new Set(fileIds ?? [])];
    if (!ids.length) return ids;
    const files = await this.prisma.storedFile.findMany({
      where: {
        id: { in: ids }, userId, workspaceId: null, eventId: null, fileRequestId: null,
        status: StoredFileStatus.READY, deletedAt: null,
      },
      select: { id: true },
    });
    if (files.length !== ids.length) {
      throw new BadRequestException('Attachments must be ready, nondeleted personal documents');
    }
    return ids;
  }

  private present<T extends { attachments: Array<{ file: { originalName: string; sizeBytes: bigint } }> }>(item: T) {
    const body = 'body' in item && typeof item.body === 'string' ? sanitizeNoteContent(item.body) : undefined;
    return {
      ...item,
      ...(body !== undefined ? { body } : {}),
      attachments: item.attachments.map(({ file, ...attachment }) => ({
        ...attachment,
        file: { ...file, name: file.originalName, sizeBytes: file.sizeBytes.toString() },
      })),
    };
  }

  private validateTaskValues(
    status: unknown,
    progress: unknown,
    urgency?: unknown,
    emailReminderEnabled?: unknown,
  ) {
    if (status !== undefined && !Object.values(PersonalTaskStatus).includes(status as PersonalTaskStatus)) {
      throw new BadRequestException('Task status is invalid');
    }
    if (urgency !== undefined && !Object.values(TaskUrgency).includes(urgency as TaskUrgency)) {
      throw new BadRequestException('Task urgency is invalid');
    }
    if (progress !== undefined && (!Number.isInteger(progress) || (progress as number) < 0 || (progress as number) > 100)) {
      throw new BadRequestException('Task progress must be an integer from 0 to 100');
    }
    if (emailReminderEnabled !== undefined && typeof emailReminderEnabled !== 'boolean') {
      throw new BadRequestException('Task email reminder preference must be a boolean');
    }
  }

  list(
    userId: string,
    query: string | { search?: string; trash?: boolean; archived?: boolean } = {},
  ) {
    const options = typeof query === 'string' ? { search: query } : query;
    this.validateNoteListFilter(options);
    const trash = options.trash;
    const archived = options.archived;
    const term = options.search?.trim();
    return this.prisma.personalNote.findMany({
      where: {
        userId,
        deletedAt: trash === true ? { not: null } : null,
        ...(trash === true ? {} : { isArchived: archived ?? false }),
        ...(term
          ? {
              OR: [
                { title: { contains: term, mode: 'insensitive' } },
                { body: { contains: term, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      include: noteInclude,
    }).then((notes) => notes.map((note) => this.present(note)));
  }

  private validateNoteListFilter(query: { trash?: boolean; archived?: boolean }) {
    if (query.trash !== undefined && query.archived !== undefined) {
      throw new BadRequestException('Use only one note state filter: trash or archived');
    }
  }

  private assertRestoreOnlyDeletedAt(value: unknown) {
    if (value !== undefined && value !== null) {
      throw new BadRequestException('Set deletedAt to null to restore a note; use DELETE to move it to trash');
    }
  }

  async create(userId: string, dto: CreateNoteDto) {
    this.assertRestoreOnlyDeletedAt(dto.deletedAt);
    const fileIds = await this.assertPersonalFiles(userId, dto.fileIds);
    return this.prisma.$transaction(async (tx) => {
      const note = await tx.personalNote.create({
        data: {
          userId, title: dto.title, body: sanitizeNoteContent(dto.body),
          isFavorite: dto.isFavorite, isPinned: dto.isPinned, isArchived: dto.isArchived,
          deletedAt: null,
        },
      });
      if (fileIds.length) {
        await tx.personalNoteAttachment.createMany({
          data: fileIds.map((fileId) => ({ userId, noteId: note.id, fileId })),
        });
      }
      return this.present(await tx.personalNote.findUniqueOrThrow({ where: { id: note.id }, include: noteInclude }));
    });
  }

  async get(userId: string, id: string) {
    const note = await this.prisma.personalNote.findFirst({
      where: { id, userId },
      include: noteInclude,
    });
    if (!note) throw new NotFoundException('Note not found');
    return this.present(note);
  }

  async update(userId: string, id: string, dto: UpdateNoteDto) {
    this.assertRestoreOnlyDeletedAt(dto.deletedAt);
    if (
      dto.title === undefined && dto.body === undefined && dto.fileIds === undefined &&
      dto.isFavorite === undefined && dto.isPinned === undefined && dto.isArchived === undefined &&
      dto.deletedAt === undefined
    ) {
      throw new BadRequestException('At least one note field must be provided');
    }

    const fileIds = dto.fileIds === undefined ? undefined : await this.assertPersonalFiles(userId, dto.fileIds);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.personalNote.updateMany({
        where: { id, userId },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.body !== undefined ? { body: sanitizeNoteContent(dto.body) } : {}),
          ...(dto.isFavorite !== undefined ? { isFavorite: dto.isFavorite } : {}),
          ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
          ...(dto.isArchived !== undefined ? { isArchived: dto.isArchived } : {}),
          ...(dto.deletedAt !== undefined ? { deletedAt: null } : {}),
        },
      });
      if (!updated.count) throw new NotFoundException('Note not found');
      if (fileIds !== undefined) {
        await tx.personalNoteAttachment.deleteMany({ where: { userId, noteId: id } });
        if (fileIds.length) {
          await tx.personalNoteAttachment.createMany({ data: fileIds.map((fileId) => ({ userId, noteId: id, fileId })) });
        }
      }
      return this.present(await tx.personalNote.findFirstOrThrow({ where: { id, userId }, include: noteInclude }));
    });
  }

  async delete(userId: string, id: string, permanent = false): Promise<void> {
    if (permanent) {
      const deleted = await this.prisma.personalNote.deleteMany({
        where: { id, userId, deletedAt: { not: null } },
      });
      if (!deleted.count) throw new NotFoundException('Trashed note not found');
      return;
    }

    const deleted = await this.prisma.personalNote.updateMany({
      where: { id, userId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (!deleted.count) throw new NotFoundException('Note not found');
  }

  async restore(userId: string, id: string): Promise<void> {
    const restored = await this.prisma.personalNote.updateMany({
      where: { id, userId, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    if (!restored.count) throw new NotFoundException('Trashed note not found');
  }

  async listTasks(userId: string) {
    const tasks = await this.prisma.personalTask.findMany({
      where: { userId }, orderBy: [{ dueAt: 'asc' }, { updatedAt: 'desc' }, { id: 'asc' }], include: taskInclude,
    });
    return tasks.map((task) => this.present(task));
  }

  async getTask(userId: string, id: string) {
    const task = await this.prisma.personalTask.findFirst({
      where: { id, userId },
      include: taskInclude,
    });
    if (!task) throw new NotFoundException('Task not found');
    return this.present(task);
  }

  async createTask(userId: string, dto: CreatePersonalTaskDto) {
    this.validateTaskValues(dto.status, dto.progress, dto.urgency, dto.emailReminderEnabled);
    const fileIds = await this.assertPersonalFiles(userId, dto.fileIds);
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.personalTask.create({
        data: {
          userId, creatorId: userId, title: dto.title,
          description: dto.description?.trim() || null,
          status: dto.status, urgency: dto.urgency ?? TaskUrgency.NORMAL, progress: dto.progress,
          dueAt: dto.dueAt ? new Date(dto.dueAt) : null,
          emailReminderEnabled: dto.emailReminderEnabled ?? false,
        },
      });
      if (fileIds.length) {
        await tx.personalTaskAttachment.createMany({
          data: fileIds.map((fileId) => ({ userId, taskId: task.id, fileId })),
        });
      }
      return this.present(await tx.personalTask.findUniqueOrThrow({ where: { id: task.id }, include: taskInclude }));
    });
  }

  async updateTask(userId: string, id: string, dto: UpdatePersonalTaskDto) {
    if (!Object.keys(dto).length) throw new BadRequestException('At least one task field must be provided');
    this.validateTaskValues(dto.status, dto.progress, dto.urgency, dto.emailReminderEnabled);
    const fileIds = dto.fileIds === undefined ? undefined : await this.assertPersonalFiles(userId, dto.fileIds);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.personalTask.updateMany({
        where: { id, userId },
        data: {
          ...(dto.title !== undefined ? { title: dto.title } : {}),
          ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.urgency !== undefined ? { urgency: dto.urgency } : {}),
          ...(dto.progress !== undefined ? { progress: dto.progress } : {}),
          ...(dto.dueAt !== undefined ? { dueAt: dto.dueAt ? new Date(dto.dueAt) : null } : {}),
          ...(dto.emailReminderEnabled !== undefined ? { emailReminderEnabled: dto.emailReminderEnabled } : {}),
        },
      });
      if (!updated.count) throw new NotFoundException('Task not found');
      if (fileIds !== undefined) {
        await tx.personalTaskAttachment.deleteMany({ where: { userId, taskId: id } });
        if (fileIds.length) {
          await tx.personalTaskAttachment.createMany({ data: fileIds.map((fileId) => ({ userId, taskId: id, fileId })) });
        }
      }
      return this.present(await tx.personalTask.findFirstOrThrow({ where: { id, userId }, include: taskInclude }));
    });
  }

  async deleteTask(userId: string, id: string) {
    const result = await this.prisma.personalTask.deleteMany({ where: { id, userId } });
    if (!result.count) throw new NotFoundException('Task not found');
  }
}
