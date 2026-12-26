import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { PasswordService } from '../auth/services/password.service';
import { ApprovalsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';

@Module({
  imports: [DomainModule],
  controllers: [ApprovalsController],
  providers: [ApprovalsService, PasswordService],
})
export class ApprovalsModule {}
