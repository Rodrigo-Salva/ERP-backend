import { Injectable, NotFoundException } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { addDaysToKey, dayKey } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { ExpiryInput } from '../dto/inventory.input';

/** Mercadería vencida o por vencer. */
@Injectable()
export class ExpiryService {
  constructor(private readonly domain: DomainService) {}

  /**
   * Cuánto queda de cada lote: como se vende primero lo que vence antes, las existencias
   * actuales pertenecen a los lotes que vencen más tarde.
   */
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
    const batches = await this.domain.db.expiryBatch.findMany({
      where: scope.where,
      orderBy: [{ expiresOn: 'desc' }, { createdAt: 'desc' }],
    });
    if (!batches.length) return { today, items: [] };
    const balances = await this.domain.db.inventoryBalance.findMany({
      where: {
        ...scope.where,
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
      const expiresOn = batch.expiresOn.toISOString().slice(0, 10);
      if (!batch.dismissedAt && expiresOn <= limit)
        found.push({ batch, expiresOn, remaining });
    }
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
