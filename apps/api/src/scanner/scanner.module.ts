import { ConfigModule } from '@nestjs/config';
import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { ScannerController } from './scanner.controller';
import { ScannerService } from './scanner.service';

@Module({
  imports: [ConfigModule, PlanCatalogueModule],
  controllers: [ScannerController],
  providers: [ScannerService, SessionGuard],
})
export class ScannerModule {}
