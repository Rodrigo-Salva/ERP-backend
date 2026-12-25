import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { addDaysToKey, dayKey } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { ExpiryInput, WriteOffInput } from '../dto/inventory.input';
import { InventoryService } from './inventory.service';

/** Mercadería vencida o por vencer. */
@Injectable()
export class ExpiryService {
  constructor(
    private readonly domain: DomainService,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * Cuánto queda de cada lote: como se vende primero lo que vence antes, las existencias
   * actuales pertenecen a los lotes que vencen más tarde.
   */
  private async allocate(
    db: Prisma.TransactionClient,
    where: {
      organizationId: string;
      branchId?: { in: string[] };
      warehouseId?: string;
      variantId?: string;
    },
  ) {
    const batches = await db.expiryBatch.findMany({
      where,
      orderBy: [{ expiresOn: 'desc' }, { createdAt: 'desc' }],
    });
    if (!batches.length) return [];
    const balances = await db.inventoryBalance.findMany({
      where: {
        ...where,
        variantId: { in: [...new Set(batches.map((b) => b.variantId))] },
      },
      select: { warehouseId: true, variantId: true, quantity: true },
    });
    const left = new Map(
      balances.map((b) => [`${b.warehouseId}:${b.variantId}`, b.quantity]),
    );
    const found = [];
    for (const batch of batches) {
      const key = `${batch.warehouseId}:${batch.variantId}`;
      const stock = left.get(key) ?? new Prisma.Decimal(0);
      if (stock.lte(0)) continue;
      const remaining = Prisma.Decimal.min(stock, batch.quantity);
      // Un lote descartado ya no avisa, pero sigue ocupando su parte del stock.
      left.set(key, stock.minus(remaining));
      found.push({
        batch,
        remaining,
        expiresOn: batch.expiresOn.toISOString().slice(0, 10),
      });
    }
    return found;
  }

  async expiring(
    actor: Actor,
    { days, branchId }: { days: number; branchId?: string },
  ) {
    const scope = await this.domain.scope(actor, branchId);
    const { timeZone } = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    const today = dayKey(new Date(), timeZone);
    const limit = addDaysToKey(today, days);
    const found = (await this.allocate(this.domain.db, scope.where)).filter(
      ({ batch, expiresOn }) => !batch.dismissedAt && expiresOn <= limit,
    );
    if (!found.length) return { today, items: [] };
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      found.map((f) => f.batch.variantId),
    );
    const warehouses = await this.domain.warehouseNames(
      this.domain.db,
      actor.organizationId,
      found.map((f) => f.batch.warehouseId),
    );
    return {
      today,
      items: found
        .map(({ batch, expiresOn, remaining }) => ({
          id: batch.id,
          variantId: batch.variantId,
          sku: labels.get(batch.variantId)?.sku ?? '',
          name: labels.get(batch.variantId)?.name ?? '',
          warehouseName: warehouses.get(batch.warehouseId) ?? '',
          expiresOn,
          quantity: remaining,
          expired: expiresOn < today,
        }))
        .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn)),
    };
  }

  /** Unidades ya vencidas (y sin dar por vistas) de un artículo en un almacén. */
  async expiredUnits(
    db: Prisma.TransactionClient,
    organizationId: string,
    warehouseId: string,
    variantId: string,
  ) {
    const { timeZone } = await db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { timeZone: true },
    });
    const today = dayKey(new Date(), timeZone);
    return (await this.allocate(db, { organizationId, warehouseId, variantId }))
      .filter(({ batch, expiresOn }) => !batch.dismissedAt && expiresOn < today)
      .reduce((sum, f) => sum.plus(f.remaining), new Prisma.Decimal(0));
  }

  /** Da de baja lo que queda de un lote: sale del inventario como pérdida y deja de avisar. */
  async writeOff(actor: Actor, id: string, body: WriteOffInput, key?: string) {
    const batch = await this.domain.db.expiryBatch.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!batch) throw new NotFoundException('Lote no encontrado');
    return this.domain.run(
      actor,
      'manage',
      `inventory.expiry_write_off:${id}`,
      body,
      async (tx, member) => {
        const entry = (
          await this.allocate(tx, {
            organizationId: actor.organizationId,
            warehouseId: batch.warehouseId,
            variantId: batch.variantId,
          })
        ).find((f) => f.batch.id === id);
        if (!entry)
          throw new ConflictException('Ese lote ya no tiene unidades');
        const movement = await this.inventory.move(
          tx,
          actor,
          member,
          batch.warehouseId,
          batch.variantId,
          entry.remaining.negated(),
          'ADJUSTMENT',
          batch.id,
          // Mismo motivo que las mermas del inventario: así suma en el reporte de pérdidas.
          'Merma: vencido',
        );
        await tx.expiryBatch.update({
          where: { id },
          data: { dismissedAt: new Date() },
        });
        await this.domain.audit(tx, actor, 'inventory.expiry_written_off', id, {
          quantity: entry.remaining,
          loss: movement.valueDelta.abs(),
          ...(body.reason ? { note: body.reason } : {}),
        });
        return {
          id,
          quantity: entry.remaining,
          loss: movement.valueDelta.abs(),
        };
      },
      { branchId: batch.branchId, idempotent: true, key },
    );
  }

  /** Para la mercadería que ya estaba en el almacén antes de anotar fechas. */
  async add(actor: Actor, body: ExpiryInput) {
    const warehouse = await this.domain.warehouse(
      this.domain.db,
      actor,
      body.warehouseId,
    );
    return this.domain.run(
      actor,
      'manage',
      'inventory.expiry',
      body,
      async (tx) => {
        const variant = await this.domain.variant(
          tx,
          actor.organizationId,
          body.variantId,
        );
        const batch = await tx.expiryBatch.create({
          data: {
            organizationId: actor.organizationId,
            branchId: warehouse.branchId,
            warehouseId: warehouse.id,
            variantId: variant.id,
            quantity: this.domain.quantity(
              body.quantity,
              variant.product.unit.precision,
            ),
            expiresOn: new Date(body.expiresOn),
          },
        });
        await this.domain.audit(tx, actor, 'inventory.expiry_added', batch.id);
        return batch;
      },
      { branchId: warehouse.branchId },
    );
  }

  async dismiss(actor: Actor, id: string) {
    const batch = await this.domain.db.expiryBatch.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!batch) throw new NotFoundException('Lote no encontrado');
    return this.domain.run(
      actor,
      'manage',
      'inventory.expiry_dismiss',
      { id },
      async (tx) => {
        const updated = await tx.expiryBatch.update({
          where: { id },
          data: { dismissedAt: new Date() },
        });
        await this.domain.audit(tx, actor, 'inventory.expiry_dismissed', id);
        return updated;
      },
      { branchId: batch.branchId },
    );
  }
}
