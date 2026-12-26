import { Injectable, NotFoundException } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { PromotionRule } from '../domain/promotions';
import { PromotionInput } from '../dto/promotion.input';

const day = (date: Date | null) =>
  date ? date.toISOString().slice(0, 10) : null;

/** Promociones programadas: por fechas, días y horario, sobre artículos elegidos. */
@Injectable()
export class PromotionsService {
  constructor(private readonly domain: DomainService) {}

  /** Promociones sin archivar, listas para evaluarse al armar una venta. */
  async active(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<PromotionRule[]> {
    const rows = await tx.promotion.findMany({
      where: { organizationId, archivedAt: null },
      include: { items: { select: { variantId: true } } },
    });
    return rows.map((p) => ({
      kind: p.kind as PromotionRule['kind'],
      percent: p.percent,
      buyQty: p.buyQty,
      payQty: p.payQty,
      specialPrice: p.specialPrice,
      validFrom: day(p.validFrom),
      validUntil: day(p.validUntil),
      weekdays: p.weekdays,
      startTime: p.startTime,
      endTime: p.endTime,
      variantIds: new Set(p.items.map((i) => i.variantId)),
    }));
  }

  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'read');
    const promotions = await this.domain.db.promotion.findMany({
      where: { organizationId: actor.organizationId, archivedAt: null },
      include: { items: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      promotions.flatMap((p) => p.items.map((i) => i.variantId)),
    );
    return promotions.map((p) => ({
      ...p,
      items: p.items.map((i) => ({
        variantId: i.variantId,
        name: labels.get(i.variantId)?.name ?? '',
      })),
    }));
  }

  create(actor: Actor, body: PromotionInput) {
    return this.domain.run(
      actor,
      'manage',
      'promotion.create',
      body,
      async (tx) => {
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const known = await tx.productVariant.count({
          where: {
            organizationId: actor.organizationId,
            id: { in: body.variantIds },
            archivedAt: null,
          },
        });
        if (known !== body.variantIds.length)
          throw new NotFoundException('Artículo no encontrado');
        const promotion = await tx.promotion.create({
          data: {
            organizationId: actor.organizationId,
            name: body.name,
            kind: body.kind,
            percent: body.percent ?? null,
            buyQty: body.buyQty ?? null,
            payQty: body.payQty ?? null,
            specialPrice:
              body.specialPrice === undefined
                ? null
                : this.domain.money(body.specialPrice, moneyPrecision),
            validFrom: body.validFrom ? new Date(body.validFrom) : null,
            validUntil: body.validUntil ? new Date(body.validUntil) : null,
            weekdays: [...new Set(body.weekdays)].sort(),
            startTime: body.startTime ?? null,
            endTime: body.endTime ?? null,
          },
        });
        await tx.promotionItem.createMany({
          data: body.variantIds.map((variantId) => ({
            organizationId: actor.organizationId,
            promotionId: promotion.id,
            variantId,
          })),
        });
        await this.domain.audit(tx, actor, 'promotion.created', promotion.id);
        return tx.promotion.findUniqueOrThrow({
          where: { id: promotion.id },
          include: { items: true },
        });
      },
    );
  }

  archive(actor: Actor, id: string) {
    return this.domain.run(
      actor,
      'manage',
      'promotion.archive',
      { id },
      async (tx) => {
        const found = await tx.promotion.updateMany({
          where: { id, organizationId: actor.organizationId, archivedAt: null },
          data: { archivedAt: new Date() },
        });
        if (!found.count)
          throw new NotFoundException('Promoción no encontrada');
        await this.domain.audit(tx, actor, 'promotion.archived', id);
        return { id };
      },
    );
  }
}
