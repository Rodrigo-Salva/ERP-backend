import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ProductionController } from './controllers/production.controller';
import { ProductionService } from './services/production.service';
import { RecipesService } from './services/recipes.service';

/** Producción: recetas y corridas que transforman insumos en producto terminado. */
@Module({
  imports: [DomainModule, InventoryModule],
  controllers: [ProductionController],
  providers: [RecipesService, ProductionService],
})
export class ProductionModule {}
