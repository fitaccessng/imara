jest.mock('@nestjs/common', () => {
  class MockLogger {
    error() {}
    warn() {}
  }
  return {
    Injectable: () => (target: unknown) => target,
    Logger: MockLogger,
  };
});

import { PaymentAttemptStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BachsPaymentService } from './bachs-payment.service';
import { PaymentReconciliationWorker } from './payment-reconciliation.worker';

describe('PaymentReconciliationWorker', () => {
  it('automatically verifies pending checkouts and continues after an individual provider failure', async () => {
    const attempts = [
      { id: 'attempt-a', checkoutId: 'chk_checkoutA' },
      { id: 'attempt-b', checkoutId: 'chk_checkoutB' },
    ];
    const findMany = jest.fn().mockResolvedValue(attempts);
    const verifyCheckoutForAdmin = jest.fn()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce({
        checkoutId: 'chk_checkoutB',
        userId: 'user-id',
        plan: 'PRO',
        status: 'SUCCEEDED',
        activated: true,
      });
    const worker = new PaymentReconciliationWorker(
      { paymentAttempt: { findMany } } as unknown as PrismaService,
      { verifyCheckoutForAdmin } as unknown as BachsPaymentService,
    );

    await worker.processPending();

    expect(findMany).toHaveBeenCalledWith({
      where: { status: PaymentAttemptStatus.PENDING, checkoutId: { not: null } },
      orderBy: { id: 'asc' },
      take: 25,
      select: { id: true, checkoutId: true },
    });
    expect(verifyCheckoutForAdmin).toHaveBeenNthCalledWith(1, 'chk_checkoutA');
    expect(verifyCheckoutForAdmin).toHaveBeenNthCalledWith(2, 'chk_checkoutB');
  });

  it('avoids overlapping reconciliation batches', async () => {
    let finishQuery: ((attempts: Array<{ id: string; checkoutId: string }>) => void) | undefined;
    const findMany = jest.fn(() => new Promise<Array<{ id: string; checkoutId: string }>>((resolve) => {
      finishQuery = resolve;
    }));
    const worker = new PaymentReconciliationWorker(
      { paymentAttempt: { findMany } } as unknown as PrismaService,
      { verifyCheckoutForAdmin: jest.fn() } as unknown as BachsPaymentService,
    );

    const firstBatch = worker.processPending();
    await worker.processPending();
    expect(findMany).toHaveBeenCalledTimes(1);

    finishQuery?.([]);
    await firstBatch;
  });
});
