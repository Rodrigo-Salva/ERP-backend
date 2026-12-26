import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { z } from 'zod';
import { requestActor as actor } from '../../../common/domain/domain.service';
import {
  InputPipe,
  PageInput,
  pageSchema,
  uuid,
} from '../../../common/domain/input';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { appointmentQuery } from '../../appointments/dto/appointments.input';
import type { AppointmentQuery } from '../../appointments/dto/appointments.input';
import { monthQuery } from '../../payroll/dto/payroll.input';
import type { MonthQuery } from '../../payroll/dto/payroll.input';
import { ReportType, reportTypeSchema } from '../dto/report-type';
import { DashboardService } from '../services/dashboard.service';
import { ProfitabilityService } from '../services/profitability.service';
import { ProductInsightsService } from '../services/product-insights.service';
import { NotificationsService } from '../services/notifications.service';
import { MonthlyResultsService } from '../services/monthly-results.service';
import { SalesInsightsService } from '../services/sales-insights.service';
import { ReportExportService } from '../services/report-export.service';
import { ReportsService } from '../services/reports.service';

const insightsSchema = z
  .object({
    days: z.coerce.number().int().min(7).max(365).default(30),
    branchId: uuid.optional(),
  })
  .strict();
const monthlySchema = z
  .object({
    months: z.coerce.number().int().min(1).max(24).default(6),
    branchId: uuid.optional(),
  })
  .strict();
const XLSX_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Nombre del archivo exportado, en español, según el reporte. */
const FILE_NAMES: Record<ReportType, string> = {
  sales: 'ventas',
  inventory: 'valoracion',
  movements: 'movimientos',
  cash: 'caja',
  purchases: 'compras',
  expenses: 'gastos',
};

@ApiTags('reports')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly exports: ReportExportService,
    private readonly dashboards: DashboardService,
    private readonly insights: ProductInsightsService,
    private readonly salesInsights: SalesInsightsService,
    private readonly monthly: MonthlyResultsService,
    private readonly notifications: NotificationsService,
    private readonly profitability: ProfitabilityService,
  ) {}

  @Get('notifications')
  notices(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifications.notices(actor(req, org));
  }

  @Get('monthly-results')
  monthlyResults(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(monthlySchema)) q: z.infer<typeof monthlySchema>,
  ) {
    return this.monthly.results(actor(req, org), q.months, q.branchId);
  }

  @Get('sales-insights')
  salesPatterns(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(insightsSchema)) q: z.infer<typeof insightsSchema>,
  ) {
    return this.salesInsights.insights(actor(req, org), q.days, q.branchId);
  }

  @Get('product-insights')
  productInsights(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(insightsSchema)) q: z.infer<typeof insightsSchema>,
  ) {
    return this.insights.insights(actor(req, org), q.days, q.branchId);
  }

  @Get('abc')
  abc(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(insightsSchema)) q: z.infer<typeof insightsSchema>,
  ) {
    return this.insights.abc(actor(req, org), q.days, q.branchId);
  }

  @Get('profitability')
  profitabilityReport(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(insightsSchema)) q: z.infer<typeof insightsSchema>,
  ) {
    return this.profitability.profitability(
      actor(req, org),
      q.days,
      q.branchId,
    );
  }

  @Get('cash-projection')
  cashProjection(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.profitability.cashProjection(actor(req, org), q.branchId);
  }

  @Get('profitability/:format')
  async profitabilityExport(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('format', new InputPipe(z.enum(['csv', 'xlsx'])))
    format: 'csv' | 'xlsx',
    @Query(new InputPipe(insightsSchema)) q: z.infer<typeof insightsSchema>,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.exports.profitabilityFile(
      actor(req, org),
      q.days,
      q.branchId,
      format,
    );
    return this.send(response, file, 'rentabilidad', format);
  }

  @Get('cash-projection/:format')
  async projectionExport(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('format', new InputPipe(z.enum(['csv', 'xlsx'])))
    format: 'csv' | 'xlsx',
    @Query(new InputPipe(pageSchema)) q: PageInput,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.exports.projectionFile(
      actor(req, org),
      q.branchId,
      format,
    );
    return this.send(response, file, 'proyeccion-caja', format);
  }

  @Get('payroll-report/:format')
  async payrollExport(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('format', new InputPipe(z.enum(['csv', 'xlsx'])))
    format: 'csv' | 'xlsx',
    @Query(new InputPipe(monthQuery)) q: MonthQuery,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.exports.payrollFile(
      actor(req, org),
      q.month,
      format,
    );
    return this.send(response, file, `sueldos-${q.month}`, format);
  }

  @Get('appointments-report/:format')
  async appointmentsExport(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('format', new InputPipe(z.enum(['csv', 'xlsx'])))
    format: 'csv' | 'xlsx',
    @Query(new InputPipe(appointmentQuery)) q: AppointmentQuery,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.exports.appointmentsFile(
      actor(req, org),
      q,
      format,
    );
    return this.send(response, file, 'citas', format);
  }

  private send(
    response: Response,
    file: Buffer | string,
    name: string,
    format: 'csv' | 'xlsx',
  ) {
    response.type(format === 'csv' ? 'text/csv' : XLSX_TYPE);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="tendio-${name}-${new Date().toISOString().slice(0, 10)}.${format}"`,
    );
    return typeof file === 'string' ? file : new StreamableFile(file);
  }

  @Get('dashboard')
  dashboard(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.dashboards.dashboard(actor(req, org), q.branchId);
  }

  @Get('audit-events')
  audit(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.reports.audit(actor(req, org), q);
  }

  @Get('reports/:type')
  report(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('type', new InputPipe(reportTypeSchema)) type: ReportType,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.reports.report(actor(req, org), type, q);
  }

  @Get('reports/:type/csv')
  async csv(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('type', new InputPipe(reportTypeSchema)) type: ReportType,
    @Query(new InputPipe(pageSchema)) q: PageInput,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.type('text/csv');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${type}.csv"`,
    );
    return this.exports.csv(actor(req, org), type, q);
  }

  @Get('reports/:type/xlsx')
  async workbook(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('type', new InputPipe(reportTypeSchema)) type: ReportType,
    @Query(new InputPipe(pageSchema)) q: PageInput,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.exports.workbook(actor(req, org), type, q);
    response.type(XLSX_TYPE);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="tendio-${FILE_NAMES[type]}-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    );
    return new StreamableFile(file.buffer);
  }
}
