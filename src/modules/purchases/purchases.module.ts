import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PurchaseReturnsService } from './services/purchase-returns.service';
import { SupplierAccountService } from './services/supplier-account.service';
import { PurchasesService } from './services/purchases.service';
import { PurchasesController } from './controllers/purchases.controller';
@Module({
  imports: [DomainModule, InventoryModule, CashModule],
  controllers: [PurchasesController],
  providers: [PurchasesService, SupplierAccountService, PurchaseReturnsService],
})
export class PurchasesModule {}
