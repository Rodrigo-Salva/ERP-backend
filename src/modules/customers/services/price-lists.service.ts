import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import {
  PriceListInput,
  PriceListItemsInput,
  PriceListPatch,
} from '../dto/customers.input';

/** Listas de precios (mayorista, empleados, …) que se asignan a clientes o a sus grupos. */
@Injectable()
export class PriceListsService {
  constructor(private readonly domain: DomainService) {}

  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const lists = await this.domain.db.priceList.findMany({
      where: { organizationId: actor.organizationId, archivedAt: null },
      orderBy: { name: 'asc' },
      include: { _count: { select: { items: true } } },
    });
    return {
      items: lists.map(({ _count, ...list }) => ({
        ...list,
        itemCount: _count.items,
      })),
    };
  }

  async items(actor: Actor, id: string) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const list = await this.domain.db.priceList.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!list) throw new NotFoundException('Lista no encontrada');
    const rows = await this.domain.db.priceListItem.findMany({
      where: { priceListId: id, organizationId: actor.organizationId },
      include: {
        variant: {
          select: {
            sku: true,
            name: true,
            price: true,
            product: { select: { name: true } },
          },
        },
      },
      orderBy: { variant: { sku: 'asc' } },
    });
    return {
      items: rows.map((row) => ({
        variantId: row.variantId,
        sku: row.variant.sku,
        name:
          row.variant.name === 'Principal'
            ? row.variant.product.name
            : `${row.variant.product.name} - ${row.variant.name}`,
        regularPrice: row.variant.price,
        price: row.price,
      })),
    };
  }

  save(actor: Actor, body: PriceListInput | PriceListPatch, id?: string) {
    return this.domain.run(
      actor,
      'manage',
      'price-list.save',
      body,
      async (tx) => {
        const { archived, name } = body as PriceListPatch;
        if (id) {
          if (
            !(await tx.priceList.findFirst({
              where: { id, organizationId: actor.organizationId },
            }))
          )
            throw new NotFoundException('Lista no encontrada');
        }
        if (
          name &&
          (await tx.priceList.findFirst({
            where: {
              organizationId: actor.organizationId,
              name,
              ...(id ? { NOT: { id } } : {}),
            },
          }))
        )
          throw new ConflictException('Ya existe una lista con ese nombre');
        if (id && archived) {
          const inUse =
            (await tx.customer.count({
              where: { organizationId: actor.organizationId, priceListId: id },
            })) +
            (await tx.customerGroup.count({
              where: {
                organizationId: actor.organizationId,
                priceListId: id,
                archivedAt: null,
              },
            }));
          if (inUse)
            throw new ConflictException(
              'La lista la usan clientes o grupos: quítasela antes de archivarla',
            );
        }
        const result = id
          ? await tx.priceList.update({
              where: { id },
              data: {
                ...(name ? { name } : {}),
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.priceList.create({
              data: { name: name!, organizationId: actor.organizationId },
            });
        await this.domain.audit(
          tx,
          actor,
          id ? 'price-list.updated' : 'price-list.created',
          result.id,
        );
        return result;
      },
    );
  }

  /** Fija (o quita, con `null`) el precio de varios artículos en la lista. */
  setItems(actor: Actor, id: string, body: PriceListItemsInput) {
    return this.domain.run(
      actor,
      'manage',
      'price-list.items',
      { id, ...body },
      async (tx) => {
        const organizationId = actor.organizationId;
        const [list, settings] = await Promise.all([
          tx.priceList.findFirst({
            where: { id, organizationId, archivedAt: null },
          }),
          tx.organization.findUniqueOrThrow({
            where: { id: organizationId },
            select: { moneyPrecision: true },
          }),
        ]);
        if (!list) throw new NotFoundException('Lista no encontrada');
        const variantIds = body.items.map((i) => i.variantId);
        if (new Set(variantIds).size !== variantIds.length)
          throw new ConflictException('Artículo repetido en la lista');
        const known = await tx.productVariant.count({
          where: { organizationId, id: { in: variantIds } },
        });
        if (known !== variantIds.length)
          throw new NotFoundException('Artículo no encontrado');
        let saved = 0;
        let removed = 0;
        for (const item of body.items) {
          const key = {
            priceListId_variantId: {
              priceListId: id,
              variantId: item.variantId,
            },
          };
          if (item.price === null) {
            const gone = await tx.priceListItem.deleteMany({
              where: {
                priceListId: id,
                variantId: item.variantId,
                organizationId,
              },
            });
            removed += gone.count;
            continue;
          }
          const price = this.domain.money(item.price, settings.moneyPrecision);
          await tx.priceListItem.upsert({
            where: key,
            create: {
              organizationId,
              priceListId: id,
              variantId: item.variantId,
              price,
            },
            update: { price },
          });
          saved += 1;
        }
        await this.domain.audit(tx, actor, 'price-list.items', id, {
          saved,
          removed,
        });
        return { saved, removed };
      },
    );
  }
}
