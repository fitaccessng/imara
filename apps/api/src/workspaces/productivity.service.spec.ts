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

describe('ProductivityService', () => {
  const authorizeWorkspace = jest.fn();
  const requireWriteAccess = jest.fn();
  const storedFileFindMany = jest.fn();
  const workspaceMemberFindFirst = jest.fn();
  const noteFindMany = jest.fn();
  const noteUpdateMany = jest.fn();
  const noteDeleteMany = jest.fn();
  const prisma = {
    storedFile: { findMany: storedFileFindMany },
    workspaceMember: { findFirst: workspaceMemberFindFirst },
    workspaceNote: { findMany: noteFindMany, updateMany: noteUpdateMany, deleteMany: noteDeleteMany },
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
    expect(requireWriteAccess).toHaveBeenCalledWith('workspace-a');
  });
});
