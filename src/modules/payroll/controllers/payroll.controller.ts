import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import {
  InputDocs,
  InputPipe,
  PageInput,
  pageSchema,
} from '../../../common/domain/input';
import {
  AdjustmentInput,
  adjustmentSchema,
  ClockInput,
  clockSchema,
  DayQuery,
  dayQuery,
  EmployeeInput,
  employeePatch,
  EmployeePatch,
  employeeSchema,
  MarkInput,
  markSchema,
  MonthQuery,
  monthQuery,
  PayInput,
  paySchema,
} from '../dto/payroll.input';
import { AttendanceService } from '../services/attendance.service';
import { EmployeesService } from '../services/employees.service';
import { PayrollService } from '../services/payroll.service';

@ApiTags('payroll')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class PayrollController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly attendance: AttendanceService,
    private readonly payroll: PayrollService,
  ) {}

  @Get('employees')
  listEmployees(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.employees.list(actor(req, org), q);
  }

  @Post('employees')
  @InputDocs(employeeSchema)
  createEmployee(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(employeeSchema)) body: EmployeeInput,
  ) {
    return this.employees.save(actor(req, org), body);
  }

  @Patch('employees/:id')
  @InputDocs(employeePatch)
  updateEmployee(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(employeePatch)) body: EmployeePatch,
  ) {
    return this.employees.save(actor(req, org), body, id);
  }

  @Get('attendance')
  day(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(dayQuery)) q: DayQuery,
  ) {
    return this.attendance.day(actor(req, org), q);
  }

  @Post('attendance/check-in')
  @InputDocs(clockSchema)
  checkIn(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(clockSchema)) body: ClockInput,
  ) {
    return this.attendance.checkIn(actor(req, org), body);
  }

  @Post('attendance/check-out')
  @InputDocs(clockSchema)
  checkOut(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(clockSchema)) body: ClockInput,
  ) {
    return this.attendance.checkOut(actor(req, org), body);
  }

  @Post('attendance/mark')
  @InputDocs(markSchema)
  mark(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(markSchema)) body: MarkInput,
  ) {
    return this.attendance.mark(actor(req, org), body);
  }

  @Get('payroll')
  sheet(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(monthQuery)) q: MonthQuery,
  ) {
    return this.payroll.sheet(actor(req, org), q);
  }

  @Post('payroll/adjustments')
  @InputDocs(adjustmentSchema)
  adjust(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(adjustmentSchema)) body: AdjustmentInput,
  ) {
    return this.payroll.adjust(actor(req, org), body);
  }

  @Post('payroll/adjustments/:id/remove')
  removeAdjustment(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.payroll.removeAdjustment(actor(req, org), id);
  }

  @Post('payroll/pay')
  @InputDocs(paySchema)
  pay(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(paySchema)) body: PayInput,
  ) {
    return this.payroll.pay(actor(req, org), body);
  }
}
