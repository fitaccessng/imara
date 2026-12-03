import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { BillingController } from './billing.controller';
import { BachsPaymentService } from './bachs-payment.service';
import { PaymentReconciliationWorker } from './payment-reconciliation.worker';

@Module({
  imports: [PlanCatalogueModule],
  controllers: [BillingController],
  providers: [BachsPaymentService, PaymentReconciliationWorker, SessionGuard],
  exports: [BachsPaymentService],
})
export class BillingModule {}
