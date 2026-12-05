import { Module } from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard';
import { PlanCatalogueModule } from '../subscriptions/plan-catalogue.module';
import { StorageModule } from '../storage/storage.module';
import { VaultPlaintextGuard } from '../storage/vault-plaintext.guard';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { OnlyOfficeController } from './onlyoffice.controller';
import { OnlyOfficeService } from './onlyoffice.service';

@Module({
  imports: [PlanCatalogueModule, StorageModule, WorkspacesModule],
  controllers: [OnlyOfficeController],
  providers: [OnlyOfficeService, SessionGuard, VaultPlaintextGuard],
})
export class OnlyOfficeModule {}
