import { Injectable, Logger } from '@nestjs/common';
import { DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';

/** Subida del costo, respecto de la compra anterior al mismo proveedor, que se avisa al dueño. */
const RISE_ALERT = new Prisma.Decimal('0.10');

interface CostRow {
  receiptId: string;
  createdAt: Date;
  supplierId: string;
  supplierName: string;
  quantity: Prisma.Decimal;
  unitCost: Prisma.Decimal;
}

/**
 * Aviso al dueño cuando un proveedor sube el precio de un artículo. El costo se toma de las
 * recepciones reales, por unidad base aunque se haya comprado por caja. (El historial para
 * consultar está en `variants/:id/price-history`.)
 */
@Injectable()
export class PurchaseCostsService {
  private readonly logger = new Logger(PurchaseCostsService.name);

  constructor(
    private readonly domain: DomainService,
    private readonly notifier: WhatsappNotifierService,
  ) {}

  private rows(
    organizationId: string,
    variantId: string,
    supplierId?: string,
    excludeReceiptId?: string,
    limit = 200,
  ): Promise<CostRow[]> {
    return this.domain.db.$queryRaw<CostRow[]>`
      SELECT r.id AS "receiptId", r."createdAt", o."supplierId", s.name AS "supplierName",
        ((rl->>'quantity')::numeric * l.factor) AS quantity,
        ((rl->>'unitCost')::numeric / l.factor) AS "unitCost"
      FROM "GoodsReceipt" r
      JOIN "PurchaseOrder" o ON o."organizationId" = r."organizationId" AND o.id = r."purchaseOrderId"
      JOIN "Supplier" s ON s."organizationId" = o."organizationId" AND s.id = o."supplierId"
      CROSS JOIN LATERAL jsonb_array_elements(r.lines) rl
      JOIN "PurchaseOrderLine" l ON l."organizationId" = r."organizationId"
        AND l.id = (rl->>'lineId')::uuid
      WHERE r."organizationId" = ${organizationId}::uuid
        AND l."variantId" = ${variantId}::uuid
        AND (${supplierId ?? null}::uuid IS NULL OR o."supplierId" = ${supplierId ?? null}::uuid)
        AND (${excludeReceiptId ?? null}::uuid IS NULL OR r.id <> ${excludeReceiptId ?? null}::uuid)
      ORDER BY r."createdAt" DESC
      LIMIT ${limit}`;
  }

  /**
   * Tras recibir una compra: si el proveedor cobra al menos 10 % más que en su compra anterior,
   * avisa al dueño. Nunca lanza: un fallo aquí no debe frenar la recepción.
   */
  async alertRises(
    organizationId: string,
    supplierId: string,
    receiptId: string,
    received: Array<{ variantId: string; unitCost: Prisma.Decimal }>,
  ): Promise<void> {
    try {
      for (const { variantId, unitCost } of received) {
        const [previous] = await this.rows(
          organizationId,
          variantId,
          supplierId,
          receiptId,
          1,
        );
        if (!previous || previous.unitCost.lte(0)) continue;
        const rise = unitCost.minus(previous.unitCost).div(previous.unitCost);
        if (rise.lt(RISE_ALERT)) continue;
        const labels = await this.domain.variantLabels(
          this.domain.db,
          organizationId,
          [variantId],
        );
        const item = labels.get(variantId);
        await this.notifier.ownerAlert(
          organizationId,
          `cost:${receiptId}:${variantId}`,
          (org) =>
            `${previous.supplierName} subió el costo de ${item?.name ?? item?.sku ?? 'un artículo'}: de ${org.currency} ${previous.unitCost.toFixed(2)} a ${org.currency} ${unitCost.toFixed(2)} (+${rise.mul(100).toFixed(1)} %).`,
        );
      }
    } catch (error) {
      this.logger.error(`Aviso de subida de costo: ${String(error)}`);
    }
  }
}
