import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { StorageController } from './storage.controller';
import { ObjectStorageService } from './object-storage.service';
import { StorageService } from './storage.service';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { DeviceBackupController } from './device-backup.controller';
import { DeviceBackupService } from './device-backup.service';
import { VaultController } from './vault.controller';
import { VaultService } from './vault.service';
import { VaultPlaintextGuard } from './vault-plaintext.guard';

@Module({
  imports: [PlanCatalogueModule],
  controllers: [StorageController, DeviceBackupController, VaultController],
  providers: [StorageService, ObjectStorageService, DeviceBackupService, VaultService, VaultPlaintextGuard, SessionGuard],
  exports: [StorageService, ObjectStorageService],
})
export class StorageModule {}
