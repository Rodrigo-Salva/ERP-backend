import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dayKey } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import {
  RecurringExpenseInput,
  RegisterRecurringInput,
} from '../dto/cash.input';
import { CashService } from './cash.service';

/** Gastos que se repiten cada mes; se registran con un clic, nunca solos. */
@Injectable()
export class RecurringExpensesService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
  ) {}

  /** Mes actual (AAAA-MM) en la zona horaria de la sucursal. */
  private async month(db: Prisma.TransactionClient, branchId: string) {
    const { timeZone } = await db.branch.findUniqueOrThrow({
      where: { id: branchId },
      select: { timeZone: true },
    });
    return dayKey(new Date(), timeZone).slice(0, 7);
  }

  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const scope = await this.domain.scope(actor);
    const items = await this.domain.db.recurringExpense.findMany({
      where: { ...scope.where, archivedAt: null },
      orderBy: [{ dayOfMonth: 'asc' }, { description: 'asc' }],
      take: 100,
    });
    return {
      items: await Promise.all(
        items.map(async (item) => ({
          ...item,
          paidThisMonth:
            item.lastMonth ===
            (await this.month(this.domain.db, item.branchId)),
        })),
      ),
    };
  }

  create(actor: Actor, body: RecurringExpenseInput) {
    return this.domain.run(
      actor,
      'manage',
      'recurring-expense.create',
      body,
      async (tx) => {
        const category = await tx.expenseCategory.findFirst({
          where: {
            id: body.categoryId,
            organizationId: actor.organizationId,
            archivedAt: null,
          },
        });
        if (!category)
          throw new NotFoundException('Categoría de gasto no encontrada');
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const amount = this.domain.money(body.amount, moneyPrecision);
        if (amount.lte(0))
          throw new BadRequestException('El gasto debe ser positivo');
        const created = await tx.recurringExpense.create({
          data: { ...body, amount, organizationId: actor.organizationId },
        });
        await this.domain.audit(
          tx,
          actor,
          'recurring-expense.created',
          created.id,
        );
        return created;
      },
      { branchId: body.branchId },
    );
  }

  private async find(actor: Actor, id: string) {
    const item = await this.domain.db.recurringExpense.findFirst({
      where: { id, organizationId: actor.organizationId, archivedAt: null },
    });
    if (!item) throw new NotFoundException('Gasto fijo no encontrado');
    return item;
  }

  async archive(actor: Actor, id: string) {
    const item = await this.find(actor, id);
    return this.domain.run(
      actor,
      'manage',
      'recurring-expense.archive',
      { id },
      async (tx) => {
        const archived = await tx.recurringExpense.update({
          where: { id },
          data: { archivedAt: new Date() },
        });
        await this.domain.audit(tx, actor, 'recurring-expense.archived', id);
        return archived;
      },
      { branchId: item.branchId },
    );
  }

  /** Registra el gasto de este mes; una sola vez por mes. */
  async register(
    actor: Actor,
    id: string,
    body: RegisterRecurringInput,
    key?: string,
  ) {
    const original = await this.find(actor, id);
    return this.domain.run(
      actor,
      'manage',
      `recurring-expense.register:${id}`,
      body,
      async (tx) => {
        const item = await tx.recurringExpense.findUniqueOrThrow({
          where: { id },
        });
        const month = await this.month(tx, item.branchId);
        if (item.archivedAt || item.lastMonth === month)
          throw new ConflictException('Este gasto ya se registró este mes');
        const expense = await this.cash.recordExpense(tx, actor, {
          branchId: item.branchId,
          categoryId: item.categoryId,
          cashSessionId: body.cashSessionId,
          amount: item.amount.toString(),
          description: item.description,
          occurredAt: new Date().toISOString(),
        });
        await tx.recurringExpense.update({
          where: { id },
          data: { lastMonth: month },
        });
        return expense;
      },
      {
        branchId: original.branchId,
        permission: body.cashSessionId ? 'cash.adjust' : undefined,
        idempotent: true,
        key,
      },
    );
  }
}
