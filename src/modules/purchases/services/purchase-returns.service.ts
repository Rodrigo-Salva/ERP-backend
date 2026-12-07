import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { json } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import { CashService } from '../../cash/services/cash.service';
import { InventoryService } from '../../inventory/services/inventory.service';
import { PurchaseReturnInput } from '../dto/purchases.input';
import { PurchasesService } from './purchases.service';
import { SupplierAccountService } from './supplier-account.service';

/** Mercadería que se devuelve al proveedor: sale del stock y compensa lo que se le debe. */
@Injectable()
export class PurchaseReturnsService {
  constructor(
    private readonly domain: DomainService,
    private readonly inventory: InventoryService,
    private readonly purchases: PurchasesService,
    private readonly accounts: SupplierAccountService,
    private readonly cash: CashService,
  ) {}

  async list(actor: Actor, orderId: string) {
    await this.purchases.get(actor, orderId);
    return this.domain.db.purchaseReturn.findMany({
      where: { organizationId: actor.organizationId, purchaseOrderId: orderId },
      orderBy: { createdAt: 'asc' },
      take: 1000,
    });
  }

  async giveBack(
    actor: Actor,
    id: string,
    body: PurchaseReturnInput,
    key?: string,
  ) {
    const original = await this.purchases.get(actor, id);
    return this.domain.run(
      actor,
      'manage',
      `purchase.return:${id}`,
      body,
      async (tx, member) => {
        const { organizationId } = actor;
        const order = await tx.purchaseOrder.findUniqueOrThrow({
          where: { id },
          include: { lines: true },
        });
        if (new Set(body.lines.map((l) => l.lineId)).size !== body.lines.length)
          throw new BadRequestException('Línea duplicada');
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
        });
        const returnId = randomUUID();
        let total = new Prisma.Decimal(0);
        for (const input of body.lines) {
          const line = order.lines.find((l) => l.id === input.lineId);
          if (!line) throw new NotFoundException('Línea no encontrada');
          const variant = await this.domain.variant(
            tx,
            organizationId,
            line.variantId,
            false,
          );
          const quantity = this.domain.quantity(
            input.quantity,
            line.factor.eq(1) ? variant.product.unit.precision : 0,
          );
          if (line.returned.plus(quantity).gt(line.received))
            throw new ConflictException('Se devuelve más de lo recibido');
          // Existencias insuficientes lo rechaza el propio movimiento de inventario.
          await this.inventory.move(
            tx,
            actor,
            member,
            order.warehouseId,
            line.variantId,
            quantity.mul(line.factor).negated(),
            'PURCHASE_RETURN',
            returnId,
            body.reason,
          );
          await tx.purchaseOrderLine.update({
            where: { id: line.id },
            data: { returned: line.returned.plus(quantity) },
          });
          total = total.plus(new Prisma.Decimal(input.unitCost).mul(quantity));
        }
        total = total.toDecimalPlaces(moneyPrecision);
        if (total.lte(0))
          throw new BadRequestException('La devolución debe tener un valor');
        // Primero se descuenta lo que aún se le debe; el resto es dinero que vuelve.
        const owed = await this.accounts.balance(
          tx,
          organizationId,
          order.supplierId,
        );
        const creditApplied = Prisma.Decimal.min(owed, total);
        const refund = total.minus(creditApplied);
        const sessionId = refund.gt(0) ? body.cashSessionId : undefined;
        await tx.purchaseReturn.create({
          data: {
            id: returnId,
            organizationId,
            purchaseOrderId: id,
            actorId: actor.userId,
            cashSessionId: sessionId,
            lines: json<Prisma.InputJsonValue>(body.lines),
            total,
            creditApplied,
            refund,
            reason: body.reason,
          },
        });
        if (sessionId)
          await this.cash.movement(
            tx,
            actor,
            sessionId,
            refund,
            'SUPPLIER_REFUND',
            returnId,
            'Reembolso de proveedor',
          );
        await this.domain.audit(tx, actor, 'purchase.returned', returnId, {
          purchaseOrderId: id,
          total,
          creditApplied,
          refund,
        });
        return {
          id: returnId,
          total,
          creditApplied,
          refund,
          balance: owed.minus(creditApplied),
        };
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
