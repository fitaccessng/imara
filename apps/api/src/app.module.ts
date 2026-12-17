import { DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { resolve } from 'path';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { SentryGlobalFilter, SentryModule } from '@sentry/nestjs/setup';
import { AuthModule } from './auth/auth.module';
import { PrismaModule } from './prisma/prisma.module';
import { StorageModule } from './storage/storage.module';
import { FileSharesModule } from './storage/file-shares.module';
import { FileRequestsModule } from './storage/file-requests.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { EventsModule } from './events/events.module';
import { AdminModule } from './admin/admin.module';
import { PlanCatalogueModule } from './subscriptions/plan-catalogue.module';
import { BillingModule } from './billing/billing.module';
import { PlatformAnnouncementsModule } from './announcements/platform-announcements.module';
import { SupportTicketModule } from './support/support-ticket.module';
import { ApprovalsModule } from './approvals/approvals.module';
import { RemindersModule } from './reminders/reminders.module';
import { SignaturesModule } from './signatures/signatures.module';
import { ReferralsModule } from './referrals/referrals.module';
import { NotesModule } from './notes/notes.module';
import { InsightsModule } from './insights/insights.module';
import { DocumentsModule } from './documents/documents.module';
import { ZohoOfficeModule } from './zoho-office/zoho-office.module';
import { ScannerModule } from './scanner/scanner.module';
import { HealthController } from './health.controller';
import { ApiErrorLoggingInterceptor } from './api-error-logging.interceptor';
import { DeviceBackupsModule } from './device-backups/device-backups.module';

@Module({
  imports: [
    SentryModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [resolve(__dirname, '../.env'), resolve(process.cwd(), '.env')],
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]) as unknown as DynamicModule,
    PrismaModule,
    PlanCatalogueModule,
    AuthModule,
    StorageModule,
    DeviceBackupsModule,
    FileSharesModule,
    FileRequestsModule,
    WorkspacesModule,
    EventsModule,
    AdminModule,
    BillingModule,
    PlatformAnnouncementsModule,
    SupportTicketModule,
    ApprovalsModule,
    RemindersModule,
    SignaturesModule,
    ReferralsModule,
    NotesModule,
    InsightsModule,
    DocumentsModule,
    ZohoOfficeModule,
    ScannerModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: SentryGlobalFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: ApiErrorLoggingInterceptor },
  ],
})
export class AppModule {}
