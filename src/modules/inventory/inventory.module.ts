import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { InventoryController } from './controllers/inventory.controller';
import { ExpiryService } from './services/expiry.service';
import { InventoryService } from './services/inventory.service';
@Module({
  imports: [DomainModule],
  controllers: [InventoryController],
  providers: [InventoryService, ExpiryService],
  exports: [InventoryService, ExpiryService],
})
export class InventoryModule {}
