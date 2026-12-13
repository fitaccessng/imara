jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    NotFoundException: MockHttpException,
  };
});

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NotesService } from './notes.service';
import { sanitizeNoteContent } from './note-content';

describe('NotesService', () => {
  const findMany = jest.fn();
  const findFirst = jest.fn();
  const create = jest.fn();
  const updateMany = jest.fn();
  const deleteMany = jest.fn();
  const storedFileFindMany = jest.fn();
  const noteCreateMany = jest.fn();
  const noteDeleteMany = jest.fn();
  const noteFindUniqueOrThrow = jest.fn();
  const noteFindFirstOrThrow = jest.fn();
  const taskCreate = jest.fn();
  const taskFindUniqueOrThrow = jest.fn();
  const taskUpdateMany = jest.fn();
  const taskDeleteMany = jest.fn();
  const taskFindFirstOrThrow = jest.fn();
  const taskFindFirst = jest.fn();
  const taskFindMany = jest.fn();
  const taskAttachmentCreateMany = jest.fn();
  const taskAttachmentDeleteMany = jest.fn();
  const tx = {
    personalNote: { create, updateMany, findUniqueOrThrow: noteFindUniqueOrThrow, findFirstOrThrow: noteFindFirstOrThrow },
    personalNoteAttachment: { createMany: noteCreateMany, deleteMany: noteDeleteMany },
    personalTask: {
      create: taskCreate, findUniqueOrThrow: taskFindUniqueOrThrow, updateMany: taskUpdateMany,
      deleteMany: taskDeleteMany, findFirstOrThrow: taskFindFirstOrThrow, findMany: taskFindMany,
      findFirst: taskFindFirst,
    },
    personalTaskAttachment: { createMany: taskAttachmentCreateMany, deleteMany: taskAttachmentDeleteMany },
  };
  const prisma = {
    personalNote: { findMany, findFirst, updateMany, deleteMany },
    personalTask: { findMany: taskFindMany, findFirst: taskFindFirst, deleteMany: taskDeleteMany },
    storedFile: { findMany: storedFileFindMany },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const service = new NotesService(prisma as never);

  beforeEach(() => jest.clearAllMocks());

  it('lists only the authenticated user’s notes and preserves title/body search', async () => {
    findMany.mockResolvedValue([]);
    await expect(service.list('user-a', { search: 'Budget' })).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId: 'user-a',
        deletedAt: null,
        isArchived: false,
        OR: [
          { title: { contains: 'Budget', mode: 'insensitive' } },
          { body: { contains: 'Budget', mode: 'insensitive' } },
        ],
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      include: expect.objectContaining({ attachments: expect.any(Object) }),
    }));
  });

  it('filters trashed and archived notes explicitly and rejects competing state filters', async () => {
    findMany.mockResolvedValue([]);
    await service.list('user-a', { trash: true });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { userId: 'user-a', deletedAt: { not: null } },
    }));
    await service.list('user-a', { archived: true });
    expect(findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { userId: 'user-a', deletedAt: null, isArchived: true },
    }));
    expect(() => service.list('user-a', { trash: true, archived: false }))
      .toThrow(BadRequestException);
  });

  it('allows only ready, nondeleted personal files as note attachments', async () => {
    storedFileFindMany.mockResolvedValue([]);
    await expect(service.create('user-a', {
      title: 'Plan', body: 'Details', fileIds: ['foreign-file'],
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(storedFileFindMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['foreign-file'] }, userId: 'user-a', workspaceId: null, eventId: null,
        fileRequestId: null, status: 'READY', deletedAt: null,
      },
      select: { id: true },
    });
  });

  it('creates a note with authorized attachments and exposes safe metadata', async () => {
    const date = new Date();
    storedFileFindMany.mockResolvedValue([{ id: 'file-a' }]);
    create.mockResolvedValue({ id: 'note-a' });
    noteCreateMany.mockResolvedValue({ count: 1 });
    noteFindUniqueOrThrow.mockResolvedValue({
      id: 'note-a', title: 'Plan', body: 'Details', createdAt: date, updatedAt: date,
      attachments: [{
        userId: 'user-a', noteId: 'note-a', fileId: 'file-a', createdAt: date,
        file: { id: 'file-a', originalName: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 123n },
      }],
    });
    const result = await service.create('user-a', { title: 'Plan', body: 'Details', fileIds: ['file-a'] });
    expect(noteCreateMany).toHaveBeenCalledWith({
      data: [{ userId: 'user-a', noteId: 'note-a', fileId: 'file-a' }],
    });
    expect(result.attachments[0].file).toEqual({
      id: 'file-a', originalName: 'plan.pdf', name: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: '123',
    });
  });

  it('sanitizes personal note content when writing and when returning legacy records', async () => {
    const unsafe = '<h2>Plan</h2><p onclick="evil()">Keep <strong>formatting</strong><script>alert(1)</script><a href="javascript:alert(2)">bad</a> <a href="https://example.com">safe</a></p>';
    const expected = sanitizeNoteContent(unsafe);
    create.mockResolvedValue({ id: 'note-safe' });
    noteFindUniqueOrThrow.mockResolvedValue({
      id: 'note-safe', title: 'Plan', body: unsafe, attachments: [],
    });

    const created = await service.create('user-a', { title: 'Plan', body: unsafe });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ body: expected }),
    }));
    expect(created.body).toBe(expected);
    expect(expected).toContain('<h2>Plan</h2>');
    expect(expected).toContain('<strong>formatting</strong>');
    expect(expected).toContain('<a href="https://example.com">safe</a>');
    expect(expected).not.toMatch(/script|onclick|javascript:/i);

    updateMany.mockResolvedValue({ count: 1 });
    noteFindFirstOrThrow.mockResolvedValue({
      id: 'note-safe', title: 'Plan', body: unsafe, attachments: [],
    });
    const updated = await service.update('user-a', 'note-safe', { body: unsafe });
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { body: expected },
    }));
    expect(updated.body).toBe(expected);

    findMany.mockResolvedValue([{ id: 'legacy-note', body: unsafe, attachments: [] }]);
    const [legacy] = await service.list('user-a');
    expect(legacy.body).toBe(expected);
  });

  it('preserves editor-safe rich formatting and removes unsafe span style values', () => {
    const clean = sanitizeNoteContent(
      '<p style="color:red">text</p><span style="color:#ff0000;font-family:Arial;font-size:16px;text-align:center;background:url(javascript:alert(1))">styled</span><span style="color:expression(alert(1))">unsafe</span>',
    );
    expect(clean).toContain('<p>text</p>');
    expect(clean).toContain('color:#ff0000');
    expect(clean).toContain('font-family:Arial');
    expect(clean).toContain('font-size:16px');
    expect(clean).toContain('text-align:center');
    expect(clean).not.toMatch(/background|javascript:|expression/i);

    const richDocument = sanitizeNoteContent(
      '<p style="text-align:center">Aligned</p><ol><li><p>Numbered</p></li></ol><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked disabled></label><div><p>Checked</p></div></li></ul><table><tr><th>Task</th><td>Owner</td></tr><tr><td>Review</td><td>Sam</td></tr></table><img src="https://example.com/note.png" alt="Note"><script>alert(1)</script>',
    );
    expect(richDocument).toContain('text-align:center');
    expect(richDocument).toContain('<ol>');
    expect(richDocument).toContain('Numbered');
    expect(richDocument).toContain('data-type="taskList"');
    expect(richDocument).toContain('data-checked="true"');
    expect(richDocument).toContain('<div><p>Checked</p></div>');
    expect(richDocument).toContain('Checked');
    expect(richDocument).toContain('<table>');
    expect(richDocument).toContain('<img src="https://example.com/note.png" alt="Note"');
    expect(richDocument).not.toContain('<script>');
  });

  it('creates personal tasks with status, progress, due date and owned attachments', async () => {
    const date = new Date();
    storedFileFindMany.mockResolvedValue([{ id: 'file-a' }]);
    taskCreate.mockResolvedValue({ id: 'task-a' });
    taskAttachmentCreateMany.mockResolvedValue({ count: 1 });
    taskFindUniqueOrThrow.mockResolvedValue({
      id: 'task-a', title: 'Review', status: 'IN_PROGRESS', progress: 40, dueAt: date,
      attachments: [{
        userId: 'user-a', taskId: 'task-a', fileId: 'file-a', createdAt: date,
        file: { id: 'file-a', originalName: 'brief.pdf', mimeType: 'application/pdf', sizeBytes: 42n },
      }],
    });

    const result = await service.createTask('user-a', {
      title: 'Review', status: 'IN_PROGRESS', urgency: 'HIGH', progress: 40,
      dueAt: date.toISOString(), emailReminderEnabled: true, fileIds: ['file-a'],
    });
    expect(taskCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        userId: 'user-a', creatorId: 'user-a', status: 'IN_PROGRESS', urgency: 'HIGH', progress: 40,
        dueAt: date, emailReminderEnabled: true,
      }),
    }));
    expect(result.attachments[0].file.sizeBytes).toBe('42');
  });

  it('defaults omitted task urgency to NORMAL', async () => {
    storedFileFindMany.mockResolvedValue([]);
    taskCreate.mockResolvedValue({ id: 'task-default' });
    taskFindUniqueOrThrow.mockResolvedValue({ id: 'task-default', attachments: [] });
    await service.createTask('user-a', { title: 'Review' });
    expect(taskCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ urgency: 'NORMAL' }),
    }));
  });

  it('rejects invalid personal task status or progress', async () => {
    await expect(service.createTask('user-a', { title: 'Bad status', status: 'UNKNOWN' as never }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateTask('user-a', 'task-a', { progress: -1 }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(service.updateTask('user-a', 'task-a', { urgency: 'URGENT' as never }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(taskCreate).not.toHaveBeenCalled();
    expect(taskUpdateMany).not.toHaveBeenCalled();
  });

  it('does not disclose another user’s task', async () => {
    taskFindFirst.mockResolvedValue(null);
    await expect(service.getTask('user-a', 'task-from-user-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(taskFindFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'task-from-user-b', userId: 'user-a' },
    }));
  });

  it('does not disclose or mutate another user’s note', async () => {
    findFirst.mockResolvedValue(null);
    await expect(service.get('user-a', 'note-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'note-id', userId: 'user-a' } }));

    updateMany.mockResolvedValue({ count: 0 });
    await expect(service.update('user-a', 'note-id', { title: 'Changed' })).rejects.toBeInstanceOf(NotFoundException);
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'note-id', userId: 'user-a' },
      data: { title: 'Changed' },
    }));

    updateMany.mockResolvedValue({ count: 0 });
    await expect(service.delete('user-a', 'note-id')).rejects.toBeInstanceOf(NotFoundException);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'note-id', userId: 'user-a', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    });
  });

  it('restores trashed notes and permits permanent deletion only from trash', async () => {
    updateMany.mockResolvedValue({ count: 1 });
    deleteMany.mockResolvedValue({ count: 0 });
    await service.restore('user-a', 'note-id');
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'note-id', userId: 'user-a', deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    await expect(service.delete('user-a', 'note-id', true)).rejects.toBeInstanceOf(NotFoundException);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { id: 'note-id', userId: 'user-a', deletedAt: { not: null } },
    });
  });

  it('requires at least one note field when updating', async () => {
    await expect(service.update('user-a', 'note-id', {})).rejects.toBeInstanceOf(BadRequestException);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('rejects client-set trash timestamps while allowing null for restore', async () => {
    await expect(service.update('user-a', 'note-id', {
      deletedAt: '2026-12-04T10:00:00.000Z',
    } as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
