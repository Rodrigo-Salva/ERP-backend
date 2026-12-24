import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { AppointmentsController } from './controllers/appointments.controller';
import { AppointmentsService } from './services/appointments.service';
import { AppointmentsCatalogService } from './services/catalog.service';

/** Citas y reservas: servicios, profesionales con horario, agenda y recordatorios. */
@Module({
  imports: [DomainModule, WhatsappModule, CashModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService, AppointmentsCatalogService],
})
export class AppointmentsModule {}
