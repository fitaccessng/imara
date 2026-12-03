import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { AnnouncementsController } from './announcements.controller';
import { PersonalNotificationsController } from './personal-notifications.controller';

@Module({
  imports: [forwardRef(() => AuthModule), PlanCatalogueModule, PrismaModule],
  controllers: [AnnouncementsController, PersonalNotificationsController],
})
export class PersonalNotificationsModule {}
