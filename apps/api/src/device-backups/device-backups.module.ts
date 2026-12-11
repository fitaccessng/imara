import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { StorageModule } from '../storage/storage.module';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { VaultPlaintextGuard } from '../storage/vault-plaintext.guard';
import { DeviceBackupsController } from './device-backups.controller';
import { DeviceBackupsService } from './device-backups.service';

@Module({
  imports: [StorageModule, PlanCatalogueModule],
  controllers: [DeviceBackupsController],
  providers: [DeviceBackupsService, SessionGuard, VaultPlaintextGuard],
})
export class DeviceBackupsModule {}
