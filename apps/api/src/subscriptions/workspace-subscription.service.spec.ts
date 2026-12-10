jest.mock('@nestjs/common', () => {
  class MockHttpException extends Error {}
  return {
    Injectable: () => (target: unknown) => target,
    ForbiddenException: MockHttpException,
    NotFoundException: MockHttpException,
  };
});

import { Plan } from '@prisma/client';
import { WorkspaceSubscriptionService } from './workspace-subscription.service';

describe('WorkspaceSubscriptionService', () => {
  const findMany = jest.fn();
  const service = new WorkspaceSubscriptionService({
    subscription: { findMany },
  } as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads unique owners in one query and computes each lifecycle', async () => {
    const currentPeriodEnd = new Date(Date.now() + 24 * 60 * 60 * 1000);
    findMany.mockResolvedValue([{
      userId: 'owner-a',
      plan: Plan.PRO,
      currentPeriodEnd,
    }]);

    const result = await service.getLifecyclesForOwners(['owner-a', 'owner-b', 'owner-a']);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: { in: ['owner-a', 'owner-b'] } },
      select: { userId: true, plan: true, currentPeriodEnd: true },
    });
    expect(result.get('owner-a')).toMatchObject({ state: 'ACTIVE', plan: Plan.PRO, restricted: false });
    expect(result.get('owner-b')).toMatchObject({ state: 'FREE', plan: Plan.FREE, restricted: false });
  });

  it('does not query when there are no owners', async () => {
    await expect(service.getLifecyclesForOwners([])).resolves.toEqual(new Map());
    expect(findMany).not.toHaveBeenCalled();
  });
});
