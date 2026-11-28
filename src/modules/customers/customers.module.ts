import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { CustomersController } from './controllers/customers.controller';
import { CustomersService } from './services/customers.service';

@Module({
  imports: [DomainModule, CashModule],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
