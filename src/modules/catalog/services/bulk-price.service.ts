import { BadRequestException, Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { BulkPriceInput } from '../dto/import.input';
import { recordPriceChanges } from './price-history';

/** Sube o baja los precios de toda la tienda o de una categoría, con vista previa. */
@Injectable()
export class BulkPriceService {
  constructor(private readonly domain: DomainService) {}

  change(actor: Actor, body: BulkPriceInput, key?: string) {
    return this.domain.run(
      actor,
      'manage',
      'product.bulk-price',
      body,
      async (tx) => {
        const { organizationId } = actor;
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
        });
        const factor = new Prisma.Decimal(body.percent).div(100).plus(1);
        if (factor.eq(1))
          throw new BadRequestException(
            'Indica un porcentaje distinto de cero',
          );
        const step = new Prisma.Decimal(body.step);
        // Redondea al múltiplo elegido sin dejar en cero algo que tenía precio.
        const next = (price: Prisma.Decimal) => {
          const rounded = price
            .mul(factor)
            .div(step)
            .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
            .mul(step)
            .toDecimalPlaces(moneyPrecision, Prisma.Decimal.ROUND_HALF_UP);
          return rounded.eq(0) && price.gt(0) ? step : rounded;
        };
        const variants = await tx.productVariant.findMany({
          where: {
            organizationId,
            archivedAt: null,
            product: {
              archivedAt: null,
              ...(body.categoryId ? { categoryId: body.categoryId } : {}),
            },
          },
          include: {
            product: { select: { name: true } },
            presentations: { where: { archivedAt: null } },
          },
          orderBy: { sku: 'asc' },
        });
        const result = {
          count: variants.length,
          samples: variants.slice(0, 8).map((v) => ({
            sku: v.sku,
            name: v.product.name,
            before: v.price.toString(),
            after: next(v.price).toString(),
          })),
        };
        if (body.preview) return result;
        for (const variant of variants) {
          await recordPriceChanges(
            tx,
            organizationId,
            actor.userId,
            variant.id,
            variant,
            { price: next(variant.price) },
          );
          await tx.productVariant.update({
            where: { id: variant.id },
            data: {
              price: next(variant.price),
              ...(variant.wholesalePrice
                ? { wholesalePrice: next(variant.wholesalePrice) }
                : {}),
            },
          });
          for (const presentation of variant.presentations)
            await tx.productPresentation.update({
              where: { id: presentation.id },
              data: { price: next(presentation.price) },
            });
        }
        await this.domain.audit(
          tx,
          actor,
          'product.prices_changed',
          actor.organizationId,
          {
            percent: body.percent,
            step: body.step,
            categoryId: body.categoryId ?? null,
            count: result.count,
          },
        );
        return result;
      },
      // La vista previa no escribe; aplicar dos veces sería grave.
      { idempotent: !body.preview, key, timeout: 60000 },
    );
  }
}
