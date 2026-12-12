import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { ComboInput } from '../dto/combo.input';

@Injectable()
export class CombosService {
  constructor(private readonly domain: DomainService) {}

  /** Combos vigentes, para venderlos y para mostrarlos en el punto de venta. */
  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'read');
    const combos = await this.domain.db.combo.findMany({
      where: { organizationId: actor.organizationId, archivedAt: null },
      include: { items: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      combos.flatMap((c) => c.items.map((i) => i.variantId)),
    );
    return combos.map((combo) => ({
      ...combo,
      items: combo.items.map((item) => ({
        ...item,
        name: labels.get(item.variantId)?.name ?? '',
      })),
    }));
  }

  create(actor: Actor, body: ComboInput) {
    return this.domain.run(
      actor,
      'manage',
      'combo.create',
      body,
      async (tx) => {
        const { moneyPrecision } = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const items = [];
        for (const item of body.items) {
          const variant = await this.domain.variant(
            tx,
            actor.organizationId,
            item.variantId,
          );
          items.push({
            organizationId: actor.organizationId,
            variantId: variant.id,
            quantity: this.domain.quantity(
              item.quantity,
              variant.product.unit.precision,
            ),
          });
        }
        const combo = await tx.combo.create({
          data: {
            organizationId: actor.organizationId,
            name: body.name,
            price: this.domain.money(body.price, moneyPrecision),
          },
        });
        await tx.comboItem.createMany({
          data: items.map((item) => ({ ...item, comboId: combo.id })),
        });
        await this.domain.audit(tx, actor, 'combo.created', combo.id);
        return tx.combo.findUniqueOrThrow({
          where: { id: combo.id },
          include: { items: true },
        });
      },
    );
  }

  archive(actor: Actor, id: string) {
    return this.domain.run(
      actor,
      'manage',
      'combo.archive',
      { id },
      async (tx) => {
        const combo = await tx.combo.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!combo) throw new NotFoundException('Combo no encontrado');
        if (combo.archivedAt)
          throw new ConflictException('El combo ya está archivado');
        const updated = await tx.combo.update({
          where: { id },
          data: { archivedAt: new Date() },
        });
        await this.domain.audit(tx, actor, 'combo.archived', id);
        return updated;
      },
    );
  }

  /** Definiciones vigentes para calcular una venta, dentro de su transacción. */
  active(tx: Prisma.TransactionClient, organizationId: string) {
    return tx.combo
      .findMany({
        where: { organizationId, archivedAt: null },
        include: { items: true },
        orderBy: { createdAt: 'asc' },
        take: 100,
      })
      .then((combos) =>
        combos.map((c) => ({
          price: c.price,
          items: c.items.map((i) => ({
            variantId: i.variantId,
            quantity: i.quantity,
          })),
        })),
      );
  }
}
