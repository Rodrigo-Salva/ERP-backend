import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SaleDocumentsService } from './services/sale-documents.service';
import { SaleReturnsService } from './services/sale-returns.service';
import { SalesService } from './services/sales.service';
import { QuotesService } from './services/quotes.service';
import { LayawaysController } from './controllers/layaways.controller';
import { LayawaysService } from './services/layaways.service';
import { CombosController } from './controllers/combos.controller';
import { CombosService } from './services/combos.service';
import { SalesController } from './controllers/sales.controller';
@Module({
  imports: [DomainModule, InventoryModule, CashModule],
  controllers: [SalesController, CombosController, LayawaysController],
  providers: [
    SaleDocumentsService,
    SalesService,
    SaleReturnsService,
    QuotesService,
    CombosService,
    LayawaysService,
  ],
})
export class SalesModule {}
