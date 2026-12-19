import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { AuthModule } from '../auth/auth.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { CatalogOrdersController } from './controllers/catalog-orders.controller';
import { CatalogOrdersService } from './services/catalog-orders.service';
import { PublicCatalogController } from './controllers/public-catalog.controller';
import { PublicCatalogService } from './services/public-catalog.service';

/** Páginas que la tienda abre al público (catálogo y pedidos) y la bandeja de pedidos. */
@Module({
  imports: [DomainModule, AuthModule, WhatsappModule],
  controllers: [PublicCatalogController, CatalogOrdersController],
  providers: [PublicCatalogService, CatalogOrdersService],
})
export class PublicCatalogModule {}
