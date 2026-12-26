import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { GoalAlertsService } from './services/goal-alerts.service';
import { DailySummaryService } from './services/daily-summary.service';
import { SensitiveAlertsService } from './services/sensitive-alerts.service';
import { WhatsappNotifierService } from './services/whatsapp-notifier.service';
import { WhatsappClient } from './services/whatsapp.client';
import { WhatsappInboundController } from './controllers/whatsapp-inbound.controller';
import { WhatsappInboundService } from './services/whatsapp-inbound.service';
import { WhatsappController } from './controllers/whatsapp.controller';

/** Avisos a clientes por WhatsApp, a través del servicio independiente de la carpeta whatssap. */
@Module({
  imports: [DomainModule],
  controllers: [WhatsappController, WhatsappInboundController],
  providers: [
    WhatsappClient,
    WhatsappNotifierService,
    SensitiveAlertsService,
    DailySummaryService,
    GoalAlertsService,
    WhatsappInboundService,
  ],
  exports: [WhatsappNotifierService],
})
export class WhatsappModule {}
