import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { DatabaseModule } from '../../database/database.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ImagesController } from './controllers/images.controller';
import { ProductImagesService } from './services/product-images.service';
import { PriceHistoryService } from './services/price-history.service';
import { BulkPriceService } from './services/bulk-price.service';
import { InternalBarcodesService } from './services/internal-barcodes.service';
import { ImportService } from './services/import.service';
import { OrganizationsModule } from '../organizations/organizations.module';
import { CategoriesController } from './controllers/categories.controller';
import { ProductsController } from './controllers/products.controller';
import { UnitsController } from './controllers/units.controller';
import { VariantsController } from './controllers/variants.controller';
import { CatalogCore } from './services/catalog-core.service';
import { CategoriesService } from './services/categories.service';
import { ProductsService } from './services/products.service';
import { UnitsService } from './services/units.service';
import { VariantsService } from './services/variants.service';

@Module({
  imports: [DatabaseModule, DomainModule, OrganizationsModule, InventoryModule],
  controllers: [
    CategoriesController,
    ProductsController,
    UnitsController,
    VariantsController,
    ImagesController,
  ],
  providers: [
    CatalogCore,
    CategoriesService,
    UnitsService,
    ProductsService,
    VariantsService,
    ImportService,
    InternalBarcodesService,
    BulkPriceService,
    PriceHistoryService,
    ProductImagesService,
  ],
})
export class CatalogModule {}
