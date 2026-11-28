import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SupplierAccountService } from './services/supplier-account.service';
import { PurchasesService } from './services/purchases.service';
import { PurchasesController } from './controllers/purchases.controller';
@Module({
  imports: [DomainModule, InventoryModule, CashModule],
  controllers: [PurchasesController],
  providers: [PurchasesService, SupplierAccountService],
})
export class PurchasesModule {}
