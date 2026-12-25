import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';
import { PublicOrderInput } from '../dto/catalog-orders.input';

/** Pedidos pendientes que una tienda tolera antes de dejar de recibir más (evita saturación). */
const MAX_PENDING = 100;

interface OrderLine {
  productId: string;
  name: string;
  quantity: number;
  price: string;
}

/** Pedidos del catálogo público: los recibe cualquiera y los decide el personal de ventas. */
@Injectable()
export class CatalogOrdersService {
  constructor(
    private readonly domain: DomainService,
    private readonly whatsapp: WhatsappNotifierService,
  ) {}

  /** Crea el pedido con precios del servidor; lo enviado por el visitante nunca fija un precio. */
  async create(slug: string, input: PublicOrderInput) {
    const org = await this.domain.db.organization.findUnique({
      where: { catalogSlug: slug },
      select: { id: true, currency: true },
    });
    if (!org) throw new NotFoundException('Catálogo no disponible');
    const pending = await this.domain.db.catalogOrder.count({
      where: { organizationId: org.id, status: 'PENDING' },
    });
    if (pending >= MAX_PENDING)
      throw new ConflictException(
        'La tienda no puede recibir más pedidos por ahora',
      );
    const products = await this.domain.db.product.findMany({
      where: {
        organizationId: org.id,
        archivedAt: null,
        isService: false,
        id: { in: input.items.map((i) => i.productId) },
      },
      select: {
        id: true,
        name: true,
        variants: {
          where: { archivedAt: null, isDefault: true },
          select: { id: true, price: true },
          take: 1,
        },
      },
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    const lines: OrderLine[] = [];
    let total = new Prisma.Decimal(0);
    for (const item of input.items) {
      const product = byId.get(item.productId);
      const variant = product?.variants[0];
      if (!product || !variant || variant.price.lte(0))
        throw new ConflictException('Un producto ya no está disponible');
      const stock = await this.domain.db.inventoryBalance.aggregate({
        where: { organizationId: org.id, variantId: variant.id },
        _sum: { quantity: true },
      });
      if (new Prisma.Decimal(stock._sum.quantity ?? 0).lt(item.quantity))
        throw new ConflictException(`No hay suficiente de ${product.name}`);
      lines.push({
        productId: product.id,
        name: product.name,
        quantity: item.quantity,
        price: variant.price.toString(),
      });
      total = total.plus(variant.price.mul(item.quantity));
    }
    const order = await this.domain.db.catalogOrder.create({
      data: {
        organizationId: org.id,
        customerName: input.customerName,
        phone: input.phone,
        note: input.note ?? null,
        lines: lines as unknown as Prisma.InputJsonValue,
        total,
      },
    });
    await this.whatsapp.catalogOrderReceived(org.id, {
      id: order.id,
      customerName: order.customerName,
      total: total.toFixed(2),
      items: lines.length,
    });
    return { id: order.id, total: total.toString(), currency: org.currency };
  }

  async list(actor: Actor, status?: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    return {
      items: await this.domain.db.catalogOrder.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(status ? { status } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    };
  }

  async decide(actor: Actor, id: string, accept: boolean) {
    const order = await this.domain.run(
      actor,
      'sell',
      `catalog-order.${accept ? 'accept' : 'reject'}:${id}`,
      { id },
      async (tx) => {
        const found = await tx.catalogOrder.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!found) throw new NotFoundException('Pedido no encontrado');
        if (found.status !== 'PENDING')
          throw new ConflictException('El pedido ya fue atendido');
        const updated = await tx.catalogOrder.update({
          where: { id },
          data: {
            status: accept ? 'ACCEPTED' : 'REJECTED',
            decidedAt: new Date(),
            decidedBy: actor.userId,
          },
        });
        await this.domain.audit(
          tx,
          actor,
          accept ? 'catalog-order.accepted' : 'catalog-order.rejected',
          id,
        );
        return updated;
      },
    );
    await this.whatsapp.catalogOrderDecided(
      actor.organizationId,
      order,
      accept,
    );
    return order;
  }
}
