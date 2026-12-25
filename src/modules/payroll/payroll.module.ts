import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { CashModule } from '../cash/cash.module';
import { PayrollController } from './controllers/payroll.controller';
import { AttendanceService } from './services/attendance.service';
import { EmployeesService } from './services/employees.service';
import { PayrollService } from './services/payroll.service';

/** Asistencia y sueldos: personal, asistencia diaria y planilla mensual que genera el gasto. */
@Module({
  imports: [DomainModule, CashModule],
  controllers: [PayrollController],
  providers: [EmployeesService, AttendanceService, PayrollService],
  exports: [PayrollService],
})
export class PayrollModule {}
