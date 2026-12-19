import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { CustomersController } from './controllers/customers.controller';
import { CustomerGroupsController } from './controllers/customer-groups.controller';
import { CustomerGroupsService } from './services/customer-groups.service';
import { PaymentPlansService } from './services/payment-plans.service';
import { CustomersService } from './services/customers.service';

@Module({
  imports: [DomainModule, CashModule],
  controllers: [CustomersController, CustomerGroupsController],
  providers: [CustomersService, CustomerGroupsService, PaymentPlansService],
})
export class CustomersModule {}
