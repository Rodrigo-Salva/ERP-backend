import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { CashModule } from '../cash/cash.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PurchaseReturnsService } from './services/purchase-returns.service';
import { PurchaseCostsService } from './services/purchase-costs.service';
import { PayablesAlertsService } from './services/payables-alerts.service';
import { SupplierAccountService } from './services/supplier-account.service';
import { PurchasesService } from './services/purchases.service';
import { PurchasesController } from './controllers/purchases.controller';
@Module({
  imports: [DomainModule, InventoryModule, CashModule, WhatsappModule],
  controllers: [PurchasesController],
  providers: [
    PurchasesService,
    SupplierAccountService,
    PurchaseReturnsService,
    PayablesAlertsService,
    PurchaseCostsService,
  ],
  exports: [SupplierAccountService],
})
export class PurchasesModule {}
