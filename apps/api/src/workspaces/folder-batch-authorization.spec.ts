jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    BadRequestException: MockHttpException,
    ConflictException: MockHttpException,
    ForbiddenException: MockHttpException,
    NotFoundException: MockHttpException,
    ServiceUnavailableException: MockHttpException,
  };
});

import { NotFoundException } from '@nestjs/common';
import { WorkspaceRole } from '@prisma/client';
import { WorkspacesService } from './workspaces.service';

describe('WorkspacesService.authorizeFolders', () => {
  const memberFindFirst = jest.fn();
  const folderFindMany = jest.fn();
  const permissionFindMany = jest.fn();
  const service = new WorkspacesService({
    workspaceMember: { findFirst: memberFindFirst },
    folder: { findMany: folderFindMany },
    folderPermission: { findMany: permissionFindMany },
  } as never, {} as never, {} as never, {} as never);

  beforeEach(() => {
    jest.clearAllMocks();
    memberFindFirst.mockResolvedValue({
      id: 'member-a',
      role: WorkspaceRole.STAFF,
      workspace: { ownerUserId: 'owner-a' },
    });
  });

  it('authorizes repeated attachments by loading shared ancestry and permissions once', async () => {
    folderFindMany.mockResolvedValueOnce([
      { id: 'folder-a', parentFolderId: 'root-a' },
      { id: 'root-a', parentFolderId: null },
    ]);
    permissionFindMany.mockResolvedValue([{
      folderId: 'root-a',
      effect: 'GRANT',
      permissionKeys: ['downloadFiles'],
      inherit: true,
    }]);

    await expect(service.authorizeFolders(
      'workspace-a',
      'user-a',
      ['folder-a', 'folder-a', 'root-a'],
      'downloadFiles',
    )).resolves.toBeUndefined();

    expect(folderFindMany).toHaveBeenCalledTimes(1);
    expect(permissionFindMany).toHaveBeenCalledTimes(1);
    expect(permissionFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        workspaceId: 'workspace-a',
        memberId: 'member-a',
        folderId: { in: ['folder-a', 'root-a'] },
      },
    }));
  });

  it('preserves the denial for unfiled attachments for non-administrators', async () => {
    await expect(service.authorizeFolders(
      'workspace-a',
      'user-a',
      [null],
      'downloadFiles',
    )).rejects.toBeInstanceOf(NotFoundException);
    expect(folderFindMany).not.toHaveBeenCalled();
    expect(permissionFindMany).not.toHaveBeenCalled();
  });

  it('does not fetch folder ancestry for workspace administrators', async () => {
    memberFindFirst.mockResolvedValue({
      id: 'member-a',
      role: WorkspaceRole.ADMIN,
      workspace: { ownerUserId: 'owner-a' },
    });

    await expect(service.authorizeFolders(
      'workspace-a',
      'user-a',
      ['folder-a'],
      'downloadFiles',
    )).resolves.toBeUndefined();

    expect(folderFindMany).not.toHaveBeenCalled();
    expect(permissionFindMany).not.toHaveBeenCalled();
  });

  it('builds permission sets in one folder and one rules query while failing closed on broken paths', async () => {
    folderFindMany.mockResolvedValue([
      { id: 'root-a', name: 'Root', parentFolderId: null, createdAt: new Date() },
      { id: 'child-a', name: 'Child', parentFolderId: 'root-a', createdAt: new Date() },
      { id: 'orphan-a', name: 'Orphan', parentFolderId: 'missing-parent', createdAt: new Date() },
    ]);
    permissionFindMany.mockResolvedValue([
      {
        folderId: 'root-a',
        effect: 'GRANT',
        permissionKeys: ['viewFiles', 'downloadFiles'],
        inherit: true,
      },
      {
        folderId: 'child-a',
        effect: 'RESTRICT',
        permissionKeys: ['viewFiles'],
        inherit: false,
      },
    ]);

    const result = await service.folderAccessSnapshot(
      'workspace-a',
      'user-a',
      ['viewFiles', 'downloadFiles'],
    );

    expect([...result.accessibleFolderIds.get('viewFiles')!]).toEqual(['root-a']);
    expect([...result.accessibleFolderIds.get('downloadFiles')!]).toEqual(['root-a', 'child-a']);
    expect(folderFindMany).toHaveBeenCalledTimes(1);
    expect(permissionFindMany).toHaveBeenCalledTimes(1);
  });

  it('limits administrator folder snapshots to the current directory', async () => {
    memberFindFirst.mockResolvedValue({
      id: 'member-a',
      role: WorkspaceRole.ADMIN,
      workspace: { ownerUserId: 'owner-a' },
    });
    folderFindMany.mockResolvedValue([
      { id: 'folder-a', name: 'Current', parentFolderId: null, createdAt: new Date() },
      { id: 'child-a', name: 'Child', parentFolderId: 'folder-a', createdAt: new Date() },
    ]);

    const result = await service.folderAccessSnapshot(
      'workspace-a',
      'user-a',
      ['viewFolder', 'viewFiles'],
      true,
      'folder-a',
    );

    expect(result.folders.map(({ id }) => id)).toEqual(['folder-a', 'child-a']);
    expect(folderFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        workspaceId: 'workspace-a',
        OR: [{ id: 'folder-a' }, { parentFolderId: 'folder-a' }],
      },
    }));
    expect(permissionFindMany).not.toHaveBeenCalled();
  });
});
