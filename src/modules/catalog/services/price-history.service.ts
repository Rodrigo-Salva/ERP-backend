import { Injectable, NotFoundException } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';

/** Cuándo cambió el precio de un artículo y a cuánto te lo han vendido los proveedores. */
@Injectable()
export class PriceHistoryService {
  constructor(private readonly domain: DomainService) {}

  async history(actor: Actor, variantId: string) {
    // Muestra costos: solo roles de gestión.
    await this.domain.authorize(this.domain.db, actor, 'manage');
    if (
      !(await this.domain.db.productVariant.findFirst({
        where: { id: variantId, organizationId: actor.organizationId },
      }))
    )
      throw new NotFoundException('Artículo no encontrado');
    const [changes, purchases] = await Promise.all([
      this.domain.db.priceChange.findMany({
        where: { organizationId: actor.organizationId, variantId },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          field: true,
          before: true,
          after: true,
          createdAt: true,
        },
      }),
      this.domain.db.$queryRaw<
        Array<{
          createdAt: Date;
          quantity: string;
          unitCost: string;
          supplierName: string | null;
        }>
      >`
        SELECT m."createdAt", trim_scale(m.delta)::text AS quantity,
          trim_scale(ROUND(m."unitCost", 4))::text AS "unitCost", s.name AS "supplierName"
        FROM "InventoryMovement" m
        LEFT JOIN "GoodsReceipt" r ON r.id = m."referenceId"
        LEFT JOIN "PurchaseOrder" o ON o.id = r."purchaseOrderId"
        LEFT JOIN "Supplier" s ON s.id = o."supplierId"
        WHERE m."organizationId" = ${actor.organizationId}::uuid
          AND m."variantId" = ${variantId}::uuid AND m.kind = 'PURCHASE'
        ORDER BY m."createdAt" DESC LIMIT 30`,
    ]);
    return { changes, purchases };
  }
}
