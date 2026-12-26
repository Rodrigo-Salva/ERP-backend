import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { CustomersController } from './controllers/customers.controller';
import { CustomerGroupsController } from './controllers/customer-groups.controller';
import { PriceListsController } from './controllers/price-lists.controller';
import { PriceListsService } from './services/price-lists.service';
import { CustomerGroupsService } from './services/customer-groups.service';
import { PaymentPlansService } from './services/payment-plans.service';
import { CustomerPrivacyService } from './services/customer-privacy.service';
import { CustomersService } from './services/customers.service';

@Module({
  imports: [DomainModule, CashModule],
  controllers: [
    CustomersController,
    CustomerGroupsController,
    PriceListsController,
  ],
  providers: [
    CustomersService,
    CustomerGroupsService,
    PaymentPlansService,
    CustomerPrivacyService,
    PriceListsService,
  ],
})
export class CustomersModule {}
