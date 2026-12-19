import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { CashController } from './controllers/cash.controller';
import { CashService } from './services/cash.service';
import { RecurringExpensesService } from './services/recurring-expenses.service';

@Module({
  imports: [DomainModule, WhatsappModule],
  controllers: [CashController],
  providers: [CashService, RecurringExpensesService],
  exports: [CashService],
})
export class CashModule {}
