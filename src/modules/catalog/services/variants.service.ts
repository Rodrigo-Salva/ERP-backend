import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput, paging } from '../../../common/domain/input';
import { recordPriceChanges } from './price-history';
import {
  PresentationInput,
  PresentationPatch,
  VariantInput,
  VariantPatch,
} from '../dto/variants.input';

@Injectable()
export class VariantsService {
  constructor(private readonly domain: DomainService) {}

  async variants(actor: Actor, q: PageInput, productId?: string) {
    const member = await this.domain.authorize(this.domain.db, actor);
    if (
      productId &&
      !(await this.domain.db.product.findFirst({
        where: { id: productId, organizationId: actor.organizationId },
      }))
    )
      throw new NotFoundException('Producto no encontrado');
    if (q.warehouseId)
      await this.domain.warehouse(this.domain.db, actor, q.warehouseId);
    const items = await this.domain.db.productVariant.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(productId ? { productId } : {}),
        ...(q.favorite ? { favorite: true } : {}),
        archivedAt: q.status === 'archived' ? { not: null } : null,
        product: { archivedAt: null, isService: false },
        ...(q.q
          ? {
              OR: [
                { sku: { contains: q.q, mode: 'insensitive' } },
                { barcode: { contains: q.q } },
                {
                  presentations: {
                    some: { archivedAt: null, barcode: { contains: q.q } },
                  },
                },
                { product: { name: { contains: q.q, mode: 'insensitive' } } },
              ],
            }
          : {}),
      },
      include: {
        product: { select: { name: true, unitId: true, imageUpdatedAt: true } },
        // La gestión del producto ve también las archivadas; vender, solo las activas.
        presentations: {
          where: productId ? {} : { archivedAt: null },
          orderBy: { factor: 'asc' },
        },
      },
      ...paging(q),
      orderBy: { sku: 'asc' },
    });
    const stock = q.warehouseId
      ? new Map(
          (
            await this.domain.db.inventoryBalance.findMany({
              where: {
                organizationId: actor.organizationId,
                warehouseId: q.warehouseId,
                variantId: { in: items.map((i) => i.id) },
              },
              select: { variantId: true, quantity: true },
            })
          ).map((b) => [b.variantId, b.quantity.toString()]),
        )
      : null;
    return {
      items: items.map(({ cost, ...variant }) => ({
        ...variant,
        ...(stock ? { stock: stock.get(variant.id) ?? '0' } : {}),
        ...(this.domain.costs(member) ? { cost } : {}),
      })),
      page: q.page,
      limit: q.limit,
    };
  }
  presentation(
    actor: Actor,
    productId: string,
    variantId: string,
    body: PresentationInput | PresentationPatch,
    id?: string,
  ) {
    return this.domain.run(
      actor,
      'manage',
      'presentation.save',
      body,
      async (tx) => {
        const { organizationId } = actor;
        const variant = await this.domain.variant(
          tx,
          organizationId,
          variantId,
        );
        if (variant.productId !== productId)
          throw new NotFoundException('Variante no encontrada');
        if (
          id &&
          !(await tx.productPresentation.findFirst({
            where: { id, organizationId, variantId },
          }))
        )
          throw new NotFoundException('Presentación no encontrada');
        const { archived, ...data } = body as PresentationPatch;
        if (
          data.barcode &&
          (await tx.productVariant.findFirst({
            where: { organizationId, barcode: data.barcode },
          }))
        )
          throw new ConflictException(
            'El código de barras ya pertenece a un producto',
          );
        let result;
        if (id) {
          result = await tx.productPresentation.update({
            where: { id },
            data: {
              ...data,
              ...(archived !== undefined
                ? { archivedAt: archived ? new Date() : null }
                : {}),
            },
          });
        } else {
          const input = body as PresentationInput;
          const factor = this.domain.quantity(
            input.factor,
            variant.product.unit.precision,
          );
          if (factor.eq(1))
            throw new BadRequestException(
              'Una presentación de 1 unidad es el propio producto',
            );
          result = await tx.productPresentation.create({
            data: { ...input, organizationId, variantId },
          });
        }
        await this.domain.audit(
          tx,
          actor,
          id ? 'presentation.updated' : 'presentation.created',
          result.id,
          { after: result },
        );
        return result;
      },
    );
  }
  variant(
    actor: Actor,
    productId: string,
    body: VariantInput | VariantPatch,
    id?: string,
  ) {
    return this.domain.run(
      actor,
      'manage',
      'variant.save',
      body,
      async (tx) => {
        if (
          !(await tx.product.findFirst({
            where: {
              id: productId,
              organizationId: actor.organizationId,
              archivedAt: null,
            },
          }))
        )
          throw new NotFoundException('Producto no encontrado');
        const { archived, ...data } = body as VariantPatch;
        const current = id
          ? await tx.productVariant.findFirst({
              where: { id, organizationId: actor.organizationId },
            })
          : null;
        const wholesale = <T>(next: T | undefined, saved: unknown) =>
          next === undefined ? saved : next;
        if (
          (wholesale(data.wholesalePrice, current?.wholesalePrice) == null) !==
          (wholesale(data.wholesaleMinQty, current?.wholesaleMinQty) == null)
        )
          throw new BadRequestException(
            'El precio por mayor necesita precio y cantidad mínima',
          );
        if (
          (wholesale(data.promoPrice, current?.promoPrice) == null) !==
          (wholesale(data.promoQty, current?.promoQty) == null)
        )
          throw new BadRequestException(
            'La promoción necesita cantidad y precio',
          );
        let before: Awaited<ReturnType<typeof tx.productVariant.findFirst>> =
          null;
        if (id) {
          before = await tx.productVariant.findFirst({
            where: { id, productId, organizationId: actor.organizationId },
          });
          if (!before) throw new NotFoundException('Variante no encontrada');
          if (before.isDefault && archived)
            throw new ConflictException(
              'Archiva el producto para desactivar su variante predeterminada',
            );
        }
        const result = id
          ? await tx.productVariant.update({
              where: { id },
              data: {
                ...data,
                ...(archived !== undefined
                  ? { archivedAt: archived ? new Date() : null }
                  : {}),
              },
            })
          : await tx.productVariant.create({
              data: {
                id: randomUUID(),
                organizationId: actor.organizationId,
                productId,
                isDefault: false,
                ...(body as VariantInput),
              },
            });
        if (before)
          await recordPriceChanges(
            tx,
            actor.organizationId,
            actor.userId,
            before.id,
            before,
            result,
          );
        await this.domain.audit(
          tx,
          actor,
          id ? 'variant.updated' : 'variant.created',
          result.id,
          { after: result },
        );
        return result;
      },
    );
  }
}
