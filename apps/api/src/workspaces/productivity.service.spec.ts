jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    NotFoundException: MockHttpException,
  };
});

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { WorkspaceMemberStatus } from '@prisma/client';
import { ProductivityService } from './productivity.service';
import { sanitizeNoteContent } from '../notes/note-content';

describe('ProductivityService', () => {
  const authorizeWorkspace = jest.fn();
  const requireWriteAccess = jest.fn();
  const storedFileFindMany = jest.fn();
  const workspaceMemberFindFirst = jest.fn();
  const noteFindMany = jest.fn();
  const noteCreate = jest.fn();
  const noteFindUniqueOrThrow = jest.fn();
  const noteFindFirstOrThrow = jest.fn();
  const noteUpdateMany = jest.fn();
  const noteDeleteMany = jest.fn();
  const noteAttachmentCreateMany = jest.fn();
  const noteAttachmentDeleteMany = jest.fn();
  const taskCreate = jest.fn();
  const taskFindUniqueOrThrow = jest.fn();
  const taskUpdateMany = jest.fn();
  const taskFindFirstOrThrow = jest.fn();
  const taskDeleteMany = jest.fn();
  const tx = {
    workspaceNote: {
      create: noteCreate, findUniqueOrThrow: noteFindUniqueOrThrow,
      findFirstOrThrow: noteFindFirstOrThrow, updateMany: noteUpdateMany,
    },
    workspaceNoteAttachment: { createMany: noteAttachmentCreateMany, deleteMany: noteAttachmentDeleteMany },
    workspaceTask: {
      create: taskCreate,
      findUniqueOrThrow: taskFindUniqueOrThrow,
      updateMany: taskUpdateMany,
      findFirstOrThrow: taskFindFirstOrThrow,
      deleteMany: taskDeleteMany,
    },
  };
  const prisma = {
    storedFile: { findMany: storedFileFindMany },
    workspaceMember: { findFirst: workspaceMemberFindFirst },
    workspaceNote: {
      findMany: noteFindMany, create: noteCreate, findUniqueOrThrow: noteFindUniqueOrThrow,
      findFirstOrThrow: noteFindFirstOrThrow, updateMany: noteUpdateMany, deleteMany: noteDeleteMany,
    },
    workspaceNoteAttachment: { createMany: noteAttachmentCreateMany, deleteMany: noteAttachmentDeleteMany },
    workspaceTask: {
      create: taskCreate,
      findUniqueOrThrow: taskFindUniqueOrThrow,
      updateMany: taskUpdateMany,
      findFirstOrThrow: taskFindFirstOrThrow,
      deleteMany: taskDeleteMany,
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const service = new ProductivityService(
    prisma as never,
    { authorizeWorkspace } as never,
    { requireWriteAccess } as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    authorizeWorkspace.mockResolvedValue({ status: WorkspaceMemberStatus.ACTIVE });
    requireWriteAccess.mockResolvedValue(undefined);
  });

  it('lists workspace notes only after active workspace authorization', async () => {
    noteFindMany.mockResolvedValue([]);
    await expect(service.listNotes('workspace-a', 'user-a')).resolves.toEqual([]);
    expect(authorizeWorkspace).toHaveBeenCalledWith('workspace-a', 'user-a');
    expect(noteFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 'workspace-a', deletedAt: null, isArchived: false },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    }));
  });

  it('includes file id, name, and mime type in workspace note attachment responses', async () => {
    noteFindMany.mockResolvedValue([{
      id: 'note-a',
      attachments: [{
        workspaceId: 'workspace-a',
        noteId: 'note-a',
        fileId: 'file-a',
        file: { id: 'file-a', originalName: 'image.png', mimeType: 'image/png', sizeBytes: 12n },
      }],
    }]);
    const [note] = await service.listNotes('workspace-a', 'user-a');
    expect(note.attachments[0].file).toMatchObject({
      id: 'file-a', name: 'image.png', mimeType: 'image/png', originalName: 'image.png',
    });
  });

  it('sanitizes workspace note content on writes and reads legacy unsafe content safely', async () => {
    const unsafe = '<h3>Agenda</h3><ul><li onclick="evil()">Review <em>draft</em><img src=x onerror=alert(1)></li></ul>';
    const expected = sanitizeNoteContent(unsafe);
    noteCreate.mockResolvedValue({ id: 'note-safe' });
    noteFindUniqueOrThrow.mockResolvedValue({
      id: 'note-safe', title: 'Agenda', body: unsafe, attachments: [],
    });

    const created = await service.createNote('workspace-a', 'user-a', { title: 'Agenda', body: unsafe });
    expect(noteCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ body: expected }),
    }));
    expect(created.body).toBe(expected);
    expect(expected).toContain('<h3>Agenda</h3>');
    expect(expected).toContain('<li>Review <em>draft</em>');
    expect(expected).not.toMatch(/onclick|onerror|javascript:/i);
    expect(expected).not.toContain('<img src="x"');

    noteUpdateMany.mockResolvedValue({ count: 1 });
    noteFindFirstOrThrow.mockResolvedValue({
      id: 'note-safe', title: 'Agenda', body: unsafe, attachments: [],
    });
    const updated = await service.updateNote('workspace-a', 'user-a', 'note-safe', { body: unsafe });
    expect(noteUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { body: expected },
    }));
    expect(updated.body).toBe(expected);

    noteFindMany.mockResolvedValue([{
      id: 'legacy-note', body: unsafe, attachments: [],
    }]);
    const [legacy] = await service.listNotes('workspace-a', 'user-a');
    expect(legacy.body).toBe(expected);
  });

  it('filters workspace notes by trash or archived state and rejects competing filters', async () => {
    noteFindMany.mockResolvedValue([]);
    await service.listNotes('workspace-a', 'user-a', { trash: true });
    expect(noteFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { workspaceId: 'workspace-a', deletedAt: { not: null } },
    }));
    await service.listNotes('workspace-a', 'user-a', { archived: true });
    expect(noteFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { workspaceId: 'workspace-a', deletedAt: null, isArchived: true },
    }));
    await expect(service.listNotes('workspace-a', 'user-a', { trash: true, archived: false }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(authorizeWorkspace).toHaveBeenCalledTimes(2);
  });

  it('soft-deletes workspace notes, restores them, and hard-deletes only trashed notes', async () => {
    noteUpdateMany.mockResolvedValue({ count: 1 });
    noteDeleteMany.mockResolvedValue({ count: 0 });
    await service.deleteNote('workspace-a', 'user-a', 'note-a');
    expect(noteUpdateMany).toHaveBeenCalledWith({
      where: { id: 'note-a', workspaceId: 'workspace-a', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
    await service.restoreNote('workspace-a', 'user-a', 'note-a');
    expect(noteUpdateMany).toHaveBeenLastCalledWith({
      where: { id: 'note-a', workspaceId: 'workspace-a', deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    await expect(service.deleteNote('workspace-a', 'user-a', 'note-a', true))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(noteDeleteMany).toHaveBeenCalledWith({
      where: { id: 'note-a', workspaceId: 'workspace-a', deletedAt: { not: null } },
    });
    expect(requireWriteAccess).toHaveBeenCalledTimes(3);
  });

  it('rejects clients setting non-null deletedAt on a workspace note update', async () => {
    await expect(service.updateNote('workspace-a', 'user-a', 'note-a', {
      deletedAt: '2026-12-04T10:00:00.000Z',
    } as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(noteUpdateMany).not.toHaveBeenCalled();
  });

  it('does not disclose content to inactive members', async () => {
    authorizeWorkspace.mockResolvedValue({ status: WorkspaceMemberStatus.SUSPENDED });
    await expect(service.listNotes('workspace-a', 'user-a')).rejects.toBeInstanceOf(NotFoundException);
    expect(noteFindMany).not.toHaveBeenCalled();
  });

  it('requires attachments to be ready and owned by the same workspace', async () => {
    storedFileFindMany.mockResolvedValue([]);
    await expect(service.createNote('workspace-a', 'user-a', {
      title: 'Meeting notes',
      body: 'Decisions',
      fileIds: ['file-from-another-workspace'],
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(storedFileFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: { in: ['file-from-another-workspace'] },
        workspaceId: 'workspace-a',
        status: 'READY',
        deletedAt: null,
      }),
    }));
    expect(requireWriteAccess).toHaveBeenCalledWith('workspace-a');
  });

  it('requires an active workspace member for assignment', async () => {
    workspaceMemberFindFirst.mockResolvedValue(null);
    await expect(service.createTask('workspace-a', 'user-a', {
      title: 'Prepare report',
      assigneeUserId: 'inactive-user',
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(workspaceMemberFindFirst).toHaveBeenCalledWith({
      where: {
        workspaceId: 'workspace-a',
        userId: 'inactive-user',
        status: WorkspaceMemberStatus.ACTIVE,
      },
      select: { id: true },
    });
  });

  it('stores the workspace task email reminder preference', async () => {
    const dueAt = new Date('2026-01-01T10:15:00.000Z');
    taskCreate.mockResolvedValue({ id: 'task-reminder' });
    taskFindUniqueOrThrow.mockResolvedValue({
      id: 'task-reminder',
      title: 'Prepare report',
      dueAt,
      emailReminderEnabled: true,
      attachments: [],
    });

    await service.createTask('workspace-a', 'user-a', {
      title: 'Prepare report',
      dueAt: dueAt.toISOString(),
      emailReminderEnabled: true,
    });

    expect(taskCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        workspaceId: 'workspace-a',
        creatorId: 'user-a',
        dueAt,
        emailReminderEnabled: true,
      }),
    }));
  });

  it('rejects empty updates instead of silently touching a task', async () => {
    await expect(service.updateTask('workspace-a', 'user-a', 'task-a', {}))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('validates workspace task status and progress bounds in the service', async () => {
    await expect(service.createTask('workspace-a', 'user-a', {
      title: 'Bad status', status: 'UNKNOWN' as never,
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateTask('workspace-a', 'user-a', 'task-a', {
      progress: 101,
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateTask('workspace-a', 'user-a', 'task-a', {
      urgency: 'URGENT' as never,
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createTask('workspace-a', 'user-a', {
      title: 'Bad reminder preference', emailReminderEnabled: 'yes' as never,
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(requireWriteAccess).toHaveBeenCalledWith('workspace-a');
  });
});
