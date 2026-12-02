import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';
import { AmbassadorReferralsService } from './ambassador-referrals.service';

@Module({
  imports: [PlanCatalogueModule],
  controllers: [ReferralsController],
  providers: [ReferralsService, AmbassadorReferralsService, SessionGuard],
  exports: [ReferralsService, AmbassadorReferralsService],
})
export class ReferralsModule {}
