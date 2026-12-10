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
import { PersonalBackupController } from './personal-backup.controller';
import { PersonalBackupService } from './personal-backup.service';

@Module({
  imports: [PlanCatalogueModule],
  controllers: [StorageController, DeviceBackupController, VaultController, PersonalBackupController],
  providers: [StorageService, ObjectStorageService, DeviceBackupService, VaultService, PersonalBackupService, VaultPlaintextGuard, SessionGuard],
  exports: [StorageService, ObjectStorageService],
})
export class StorageModule {}
