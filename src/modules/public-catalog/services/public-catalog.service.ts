import { Injectable, NotFoundException } from '@nestjs/common';
import { DomainService } from '../../../common/domain/domain.service';

const MAX_ITEMS = 500;

/**
 * Catálogo que la tienda decide compartir. Solo sale nombre, categoría, precio de venta,
 * foto y si hay existencias: nunca costos, SKU, cantidades ni datos de clientes.
 */
@Injectable()
export class PublicCatalogService {
  constructor(private readonly domain: DomainService) {}

  private async organization(slug: string) {
    const org = await this.domain.db.organization.findUnique({
      where: { catalogSlug: slug },
      select: { id: true, name: true, currency: true, locale: true },
    });
    if (!org) throw new NotFoundException('Catálogo no disponible');
    return org;
  }

  async show(slug: string) {
    const org = await this.organization(slug);
    const products = await this.domain.db.product.findMany({
      where: { organizationId: org.id, archivedAt: null, isService: false },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: MAX_ITEMS,
      select: {
        id: true,
        name: true,
        description: true,
        imageUpdatedAt: true,
        category: { select: { name: true } },
        variants: {
          where: { archivedAt: null, isDefault: true },
          select: { id: true, price: true },
          take: 1,
        },
      },
    });
    const variantIds = products.flatMap((p) => p.variants.map((v) => v.id));
    const stocked = new Set(
      (
        await this.domain.db.inventoryBalance.groupBy({
          by: ['variantId'],
          where: {
            organizationId: org.id,
            variantId: { in: variantIds },
            quantity: { gt: 0 },
          },
        })
      ).map((b) => b.variantId),
    );
    return {
      name: org.name,
      currency: org.currency,
      locale: org.locale,
      items: products.flatMap((p) => {
        const variant = p.variants[0];
        if (!variant || variant.price.lte(0)) return [];
        return [
          {
            id: p.id,
            name: p.name,
            description: p.description,
            category: p.category?.name ?? null,
            price: variant.price,
            inStock: stocked.has(variant.id),
            imageVersion: p.imageUpdatedAt?.getTime() ?? null,
          },
        ];
      }),
    };
  }

  async image(slug: string, productId: string) {
    const org = await this.organization(slug);
    const image = await this.domain.db.productImage.findFirst({
      where: {
        organizationId: org.id,
        productId,
        product: { archivedAt: null },
      },
    });
    if (!image) throw new NotFoundException('Sin foto');
    return { contentType: image.contentType, data: Buffer.from(image.data) };
  }
}
