import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { DeliveriesController } from './controllers/deliveries.controller';
import { CouriersService } from './services/couriers.service';
import { DeliveriesService } from './services/deliveries.service';
import { DeliveryEventsService } from './services/delivery-events.service';

/** Reparto: repartidores, asignación de pedidos a domicilio y su línea de tiempo. */
@Module({
  imports: [DomainModule],
  controllers: [DeliveriesController],
  providers: [DeliveriesService, CouriersService, DeliveryEventsService],
  exports: [DeliveryEventsService],
})
export class DeliveriesModule {}
