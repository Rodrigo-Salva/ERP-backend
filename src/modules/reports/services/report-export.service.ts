import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput } from '../../../common/domain/input';
import type { ListReportType, ReportType, Row } from '../dto/report-type';
import { csv, flattenRow } from '../exports/csv';
import {
  cashSheets,
  expensesSheets,
  inventorySheets,
  movementsSheets,
  purchasesSheets,
  salesSheets,
} from '../exports/report-sheets';
import {
  buildWorkbook,
  formatLocal,
  type Sheet,
  type WorkbookMeta,
} from '../exports/report-workbook';
import {
  projectionSheets,
  profitabilitySheets,
} from '../exports/profitability-sheets';
import { appointmentSheets, payrollSheets } from '../exports/operations-sheets';
import { AppointmentsService } from '../../appointments/services/appointments.service';
import type { AppointmentQuery } from '../../appointments/dto/appointments.input';
import { PayrollService } from '../../payroll/services/payroll.service';
import { ProfitabilityService } from './profitability.service';
import { ReportsService } from './reports.service';

/** Exportaciones: CSV y libro de Excel con el mismo alcance y filtros que la pantalla. */
@Injectable()
export class ReportExportService {
  constructor(
    private readonly domain: DomainService,
    private readonly reports: ReportsService,
    private readonly profitability: ProfitabilityService,
    private readonly payroll: PayrollService,
    private readonly appointments: AppointmentsService,
  ) {}

  async csv(actor: Actor, type: ReportType, q: PageInput): Promise<string> {
    if (type === 'sales') {
      // Solo los totales: los rankings y cobros por método tienen su propia hoja en Excel.
      const summary = await this.reports.salesSummary(actor, q);
      return csv([
        Object.fromEntries(
          Object.entries(summary).filter(
            ([key]) => key !== 'topProducts' && key !== 'byMethod',
          ),
        ),
      ]);
    }
    return csv((await this.reports.collect(actor, type, q)).map(flattenRow));
  }

  async workbook(actor: Actor, type: ReportType, q: PageInput) {
    const [meta, sheets] = await Promise.all([
      this.meta(actor, q),
      this.sheets(actor, type, q),
    ]);
    return { buffer: await buildWorkbook(sheets, meta) };
  }

  /** Rentabilidad por categoría y cliente (Excel o CSV de la hoja de clientes). */
  async profitabilityFile(
    actor: Actor,
    days: number,
    branchId: string | undefined,
    format: 'csv' | 'xlsx',
  ) {
    const result = await this.profitability.profitability(
      actor,
      days,
      branchId,
    );
    const sheets = profitabilitySheets(result);
    return this.file(actor, branchId, sheets, format);
  }

  async projectionFile(
    actor: Actor,
    branchId: string | undefined,
    format: 'csv' | 'xlsx',
  ) {
    const sheets = projectionSheets(
      await this.profitability.cashProjection(actor, branchId),
    );
    return this.file(actor, branchId, sheets, format);
  }

  /** Planilla de sueldos de un mes (solo quien gestiona). */
  async payrollFile(actor: Actor, month: string, format: 'csv' | 'xlsx') {
    const sheets = payrollSheets(await this.payroll.sheet(actor, { month }));
    return this.tableFile(actor, undefined, sheets, format, month);
  }

  /** Citas de un rango de días, con lo cobrado y el resumen por profesional. */
  async appointmentsFile(
    actor: Actor,
    q: AppointmentQuery,
    format: 'csv' | 'xlsx',
  ) {
    const { items } = await this.appointments.list(actor, q);
    return this.tableFile(
      actor,
      q.branchId,
      appointmentSheets(items),
      format,
      `${q.fromDay} a ${q.toDay}`,
    );
  }

  /** CSV de la primera hoja con sus encabezados legibles; el Excel lleva todas las hojas. */
  private async tableFile(
    actor: Actor,
    branchId: string | undefined,
    sheets: Sheet[],
    format: 'csv' | 'xlsx',
    period: string,
  ): Promise<Buffer | string> {
    if (format === 'xlsx')
      return this.file(actor, branchId, sheets, format, period);
    const [main] = sheets;
    return csv(
      main!.rows.map((row) =>
        Object.fromEntries(
          main!.columns.map((column) => {
            const value = row[column.key];
            return [
              column.header,
              value instanceof Date ? value.toISOString() : value,
            ];
          }),
        ),
      ),
    );
  }

  private async file(
    actor: Actor,
    branchId: string | undefined,
    sheets: Sheet[],
    format: 'csv' | 'xlsx',
    period?: string,
  ): Promise<Buffer | string> {
    if (format === 'csv')
      return csv(
        sheets.flatMap((sheet) =>
          sheet.rows.map((r) => {
            const cells = Object.fromEntries(
              Object.entries(r).filter(([key]) => key !== '__kind'),
            );
            return { hoja: sheet.name, ...cells };
          }),
        ),
      );
    const meta = await this.meta(actor, { branchId } as PageInput);
    return buildWorkbook(sheets, period ? { ...meta, period } : meta);
  }

  /** Datos de cabecera: tienda, sucursal, período, zona horaria y símbolo de moneda. */
  private async meta(actor: Actor, q: PageInput): Promise<WorkbookMeta> {
    const [organization, branch] = await Promise.all([
      this.domain.db.organization.findUniqueOrThrow({
        where: { id: actor.organizationId },
      }),
      q.branchId
        ? this.domain.db.branch.findFirst({
            where: { id: q.branchId, organizationId: actor.organizationId },
          })
        : null,
    ]);
    const timeZone = branch?.timeZone ?? organization.timeZone;
    const day = (iso: string) =>
      formatLocal(new Date(iso), timeZone).split(',')[0];
    return {
      organization: organization.name,
      branch: branch?.name ?? 'Todas las sucursales',
      period:
        q.fromDay || q.toDay
          ? `${q.fromDay ?? 'inicio'} a ${q.toDay ?? 'hoy'}`
          : q.from || q.to
            ? `${q.from ? day(q.from) : 'inicio'} a ${q.to ? day(q.to) : 'hoy'}`
            : 'Todo el historial',
      timeZone,
      currencySymbol:
        new Intl.NumberFormat(organization.locale, {
          style: 'currency',
          currency: organization.currency,
        })
          .formatToParts(0)
          .find((part) => part.type === 'currency')?.value ??
        organization.currency,
      generatedAt: new Date(),
    };
  }

  private async sheets(
    actor: Actor,
    type: ReportType,
    q: PageInput,
  ): Promise<Sheet[]> {
    if (type === 'sales')
      return salesSheets(await this.reports.salesSummary(actor, q));
    const items = await this.reports.collect(actor, type, q);
    return this.listSheets(actor, type, items);
  }

  private async listSheets(
    actor: Actor,
    type: ListReportType,
    items: Row[],
  ): Promise<Sheet[]> {
    switch (type) {
      case 'inventory':
        return inventorySheets(items);
      case 'movements':
        return movementsSheets(items);
      case 'purchases':
        return purchasesSheets(items);
      case 'cash':
        return cashSheets(items, await this.registerNames(actor, items));
      case 'expenses':
        return expensesSheets(items, await this.categoryNames(actor, items));
    }
  }

  private async registerNames(actor: Actor, items: Row[]) {
    const rows = await this.domain.db.cashRegister.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: items.map((i) => String(i.cashRegisterId)) },
      },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async categoryNames(actor: Actor, items: Row[]) {
    const rows = await this.domain.db.expenseCategory.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: items.map((i) => String(i.categoryId)) },
      },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}
