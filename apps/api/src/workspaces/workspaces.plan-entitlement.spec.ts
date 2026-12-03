jest.mock('@nestjs/common', () => {
  class MockConflictException extends Error {}
  class MockForbiddenException extends Error {}
  return {
    ConflictException: MockConflictException,
    ForbiddenException: MockForbiddenException,
    Injectable: () => (target: unknown) => target,
  };
});

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Plan, Prisma, WorkspaceRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../auth/mailer.service';
import { WorkspacesService } from './workspaces.service';

describe('WorkspacesService persisted plan limits', () => {
  it.each([Plan.PRO, Plan.BUSINESS])('allows %s subscribers to create additional businesses', async (plan) => {
    const createdAt = new Date();
    const tx = {
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan }) },
      workspace: {
        count: jest.fn(),
        create: jest.fn().mockResolvedValue({ id: 'new-workspace', name: 'New business', createdAt }),
      },
      workspaceMember: { create: jest.fn().mockResolvedValue(undefined) },
      auditLog: { create: jest.fn().mockResolvedValue(undefined) },
    };
    const prisma = {
      $transaction: jest.fn((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const plans = {
      currentPlan: jest.fn(async (subscription: { plan: string }) => subscription.plan),
      getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 15_000n }),
    };
    const service = new WorkspacesService(
      prisma as unknown as PrismaService,
      {} as MailerService,
      plans as never,
      {} as never,
    );

    await expect(service.createWorkspace('owner-id', { name: 'New business' } as never)).resolves.toEqual({
      id: 'new-workspace',
      name: 'New business',
      role: WorkspaceRole.OWNER,
      createdAt,
    });

    expect(tx.workspace.count).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it('allows a free subscriber to create their first business', async () => {
    const createdAt = new Date();
    const tx = {
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan: Plan.FREE }) },
      workspace: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'first-workspace', name: 'First business', createdAt }),
      },
      workspaceMember: { create: jest.fn().mockResolvedValue(undefined) },
      auditLog: { create: jest.fn().mockResolvedValue(undefined) },
    };
    const prisma = {
      $transaction: jest.fn((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const service = new WorkspacesService(
      prisma as unknown as PrismaService,
      {} as MailerService,
      {
        currentPlan: jest.fn().mockResolvedValue(Plan.FREE),
        getEntitlements: jest.fn().mockResolvedValue({ storageLimitBytes: 15_000n }),
      } as never,
      {} as never,
    );

    await expect(service.createWorkspace('owner-id', { name: 'First business' } as never)).resolves.toMatchObject({
      id: 'first-workspace',
      role: WorkspaceRole.OWNER,
    });
    expect(tx.workspace.count).toHaveBeenCalledWith({ where: { ownerUserId: 'owner-id' } });
  });

  it('requires a paid plan before a free subscriber can create a second business', async () => {
    const tx = {
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan: Plan.FREE }) },
      workspace: { count: jest.fn().mockResolvedValue(1) },
    };
    const prisma = {
      $transaction: jest.fn((callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
    };
    const service = new WorkspacesService(
      prisma as unknown as PrismaService,
      {} as MailerService,
      {
        currentPlan: jest.fn().mockResolvedValue(Plan.FREE),
        getEntitlements: jest.fn(),
      } as never,
      {} as never,
    );

    await expect(service.createWorkspace('owner-id', { name: 'Second business' } as never))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('counts active members and pending invites against the current catalogue staff limit', async () => {
    const tx = {
      subscription: {
        findUnique: jest.fn().mockResolvedValue({ plan: 'PRO' }),
      },
      workspaceMember: { count: jest.fn().mockResolvedValue(1) },
      workspaceInvitation: { count: jest.fn().mockResolvedValue(1) },
    };
    const getEntitlements = jest.fn().mockResolvedValue({
      staffLimit: 2,
      activeEventLimit: 10,
      storageLimitBytes: 15_000n,
      canEditDocuments: true,
      canScanDocuments: true,
      advancedTeamManagement: false,
    });
    const currentPlan = jest.fn(async (subscription: { plan: string }) => subscription.plan);
    const service = new WorkspacesService(
      {} as PrismaService,
      {} as MailerService,
      { getEntitlements, currentPlan } as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined), getLifecycle: jest.fn().mockResolvedValue({ state: 'ACTIVE', restricted: false }) } as never,
    );
    const assertCapacity = (
      service as unknown as {
        assertStaffCapacity(
          transaction: Prisma.TransactionClient,
          workspaceId: string,
          ownerUserId: string,
        ): Promise<void>;
      }
    ).assertStaffCapacity.bind(service);

    await expect(assertCapacity(tx as never, 'workspace-id', 'owner-id'))
      .rejects.toBeInstanceOf(ConflictException);
    expect(getEntitlements).toHaveBeenCalledWith('PRO', tx);
  });

  it('uses the advanced-team catalogue feature when assigning the manager role', async () => {
    const tx = {
      subscription: { findUnique: jest.fn().mockResolvedValue({ plan: 'PRO' }) },
    };
    const requireAdvancedTeamManagement = jest.fn().mockResolvedValue(undefined);
    const currentPlan = jest.fn(async (subscription: { plan: string }) => subscription.plan);
    const service = new WorkspacesService(
      {} as PrismaService,
      {} as MailerService,
      { requireAdvancedTeamManagement, currentPlan } as never,
      { requireWriteAccess: jest.fn().mockResolvedValue(undefined), getLifecycle: jest.fn().mockResolvedValue({ state: 'ACTIVE', restricted: false }) } as never,
    );
    const assertManagerRoleAvailable = (
      service as unknown as {
        assertManagerRoleAvailable(
          transaction: Prisma.TransactionClient,
          ownerUserId: string,
          role: WorkspaceRole,
        ): Promise<void>;
      }
    ).assertManagerRoleAvailable.bind(service);

    await assertManagerRoleAvailable(tx as never, 'owner-id', WorkspaceRole.STAFF);
    expect(requireAdvancedTeamManagement).not.toHaveBeenCalled();
    await assertManagerRoleAvailable(tx as never, 'owner-id', WorkspaceRole.MANAGER);
    expect(requireAdvancedTeamManagement).toHaveBeenCalledWith('PRO', tx);
  });
});
