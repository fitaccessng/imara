import { forwardRef, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { AnnouncementsController } from './announcements.controller';
import { PersonalNotificationsController } from './personal-notifications.controller';
import { FirebasePushService } from './firebase-push.service';
import { WebPushService } from './web-push.service';

@Module({
  imports: [forwardRef(() => AuthModule), PlanCatalogueModule, PrismaModule],
  controllers: [AnnouncementsController, PersonalNotificationsController],
  providers: [FirebasePushService, WebPushService],
  exports: [FirebasePushService, WebPushService],
})
export class PersonalNotificationsModule {}
