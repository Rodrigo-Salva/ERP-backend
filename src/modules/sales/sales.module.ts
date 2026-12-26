import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { DeliveriesModule } from '../deliveries/deliveries.module';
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
import { PromotionsController } from './controllers/promotions.controller';
import { PromotionsService } from './services/promotions.service';
import { GiftCardsController } from './controllers/gift-cards.controller';
import { GiftCardsService } from './services/gift-cards.service';
import { CouponsController } from './controllers/coupons.controller';
import { CouponsService } from './services/coupons.service';
import { SalesController } from './controllers/sales.controller';
@Module({
  imports: [
    DomainModule,
    InventoryModule,
    CashModule,
    WhatsappModule,
    DeliveriesModule,
  ],
  controllers: [
    SalesController,
    CombosController,
    PromotionsController,
    GiftCardsController,
    LayawaysController,
    CouponsController,
  ],
  providers: [
    SaleDocumentsService,
    SalesService,
    SaleReturnsService,
    QuotesService,
    CombosService,
    PromotionsService,
    GiftCardsService,
    LayawaysService,
    CouponsService,
  ],
  exports: [SalesService],
})
export class SalesModule {}
