import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { StorageModule } from '../storage/storage.module';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { VaultPlaintextGuard } from '../storage/vault-plaintext.guard';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { ZohoOfficeController } from './zoho-office.controller';
import { ZohoOfficeService } from './zoho-office.service';

@Module({
  imports: [PlanCatalogueModule, StorageModule, WorkspacesModule],
  controllers: [ZohoOfficeController],
  providers: [ZohoOfficeService, SessionGuard, VaultPlaintextGuard],
})
export class ZohoOfficeModule {}
