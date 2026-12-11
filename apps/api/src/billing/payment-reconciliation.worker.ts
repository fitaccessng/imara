import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PaymentAttemptStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BachsPaymentService } from './bachs-payment.service';

const BATCH_SIZE = 25;

@Injectable()
export class PaymentReconciliationWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentReconciliationWorker.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private cursor: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: BachsPaymentService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(process.env.BACHS_PAYMENT_RECONCILIATION_INTERVAL_MS ?? 60_000);
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
      throw new Error('BACHS_PAYMENT_RECONCILIATION_INTERVAL_MS must be an integer of at least 1000');
    }
    this.timer = setInterval(() => {
      void this.processPending().catch((error: unknown) => {
        this.logger.error(`Bachs payment reconciliation batch failed: ${
          error instanceof Error ? error.message : 'unknown error'
        }`);
      });
    }, intervalMs);
    this.timer.unref();
    void this.processPending().catch((error: unknown) => {
      this.logger.error(`Bachs payment reconciliation batch failed: ${
        error instanceof Error ? error.message : 'unknown error'
      }`);
    });
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async processPending(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const attempts = await this.prisma.paymentAttempt.findMany({
        where: {
          status: PaymentAttemptStatus.PENDING,
          checkoutId: { not: null },
          ...(this.cursor ? { id: { gt: this.cursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
        select: {
          id: true,
          userId: true,
          checkoutId: true,
          plan: true,
          amountMinor: true,
          currency: true,
          user: { select: { email: true } },
        },
      });
      if (!attempts.length) {
        this.cursor = null;
        return;
      }

      for (const attempt of attempts) {
        this.cursor = attempt.id;
        if (!attempt.checkoutId) continue;
        try {
          await this.payments.verifySelectedCheckoutForAdmin(attempt);
        } catch (error) {
          this.logger.warn(`Could not reconcile Bachs payment attempt ${attempt.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`);
        }
      }
      if (attempts.length < BATCH_SIZE) this.cursor = null;
    } finally {
      this.running = false;
    }
  }
}
