import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashController } from './controllers/cash.controller';
import { CashService } from './services/cash.service';
import { RecurringExpensesService } from './services/recurring-expenses.service';

@Module({
  imports: [DomainModule],
  controllers: [CashController],
  providers: [CashService, RecurringExpensesService],
  exports: [CashService],
})
export class CashModule {}
