import { Module } from '@nestjs/common';
import { DomainModule } from '../../common/domain/domain.module';
import { AppointmentsModule } from '../appointments/appointments.module';
import { InventoryModule } from '../inventory/inventory.module';
import { PurchasesModule } from '../purchases/purchases.module';
import { PayrollModule } from '../payroll/payroll.module';
import { ReportsController } from './controllers/reports.controller';
import { AuditReportService } from './services/audit-report.service';
import { CashReportService } from './services/cash-report.service';
import { DashboardService } from './services/dashboard.service';
import { OperationsSummaryService } from './services/operations-summary.service';
import { NotificationsService } from './services/notifications.service';
import { MonthlyResultsService } from './services/monthly-results.service';
import { SalesInsightsService } from './services/sales-insights.service';
import { ProfitabilityService } from './services/profitability.service';
import { ProductInsightsService } from './services/product-insights.service';
import { PurchasesReportService } from './services/purchases-report.service';
import { ReportExportService } from './services/report-export.service';
import { ReportSupportService } from './services/report-support.service';
import { ReportsService } from './services/reports.service';
import { SalesReportService } from './services/sales-report.service';
import { StockReportService } from './services/stock-report.service';

@Module({
  imports: [
    DomainModule,
    InventoryModule,
    PayrollModule,
    AppointmentsModule,
    PurchasesModule,
  ],
  controllers: [ReportsController],
  providers: [
    ReportSupportService,
    ProfitabilityService,
    SalesReportService,
    StockReportService,
    CashReportService,
    PurchasesReportService,
    AuditReportService,
    DashboardService,
    OperationsSummaryService,
    ReportsService,
    ReportExportService,
    ProductInsightsService,
    SalesInsightsService,
    MonthlyResultsService,
    NotificationsService,
  ],
})
export class ReportsModule {}
