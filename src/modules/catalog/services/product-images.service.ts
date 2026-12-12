import { Injectable, NotFoundException } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { ImageInput } from '../dto/image.input';

@Injectable()
export class ProductImagesService {
  constructor(private readonly domain: DomainService) {}

  async get(actor: Actor, productId: string) {
    await this.domain.authorize(this.domain.db, actor, 'read');
    const image = await this.domain.db.productImage.findUnique({
      where: {
        organizationId_productId: {
          organizationId: actor.organizationId,
          productId,
        },
      },
    });
    if (!image) throw new NotFoundException('El producto no tiene foto');
    return { contentType: image.contentType, data: Buffer.from(image.data) };
  }

  save(actor: Actor, productId: string, body: ImageInput) {
    return this.domain.run(
      actor,
      'manage',
      'product.image',
      { productId, size: body.data.length },
      async (tx) => {
        const product = await tx.product.findFirst({
          where: { id: productId, organizationId: actor.organizationId },
        });
        if (!product) throw new NotFoundException('Producto no encontrado');
        const data = Buffer.from(body.data, 'base64');
        const key = {
          organizationId_productId: {
            organizationId: actor.organizationId,
            productId,
          },
        };
        await tx.productImage.upsert({
          where: key,
          create: {
            organizationId: actor.organizationId,
            productId,
            contentType: body.contentType,
            data,
          },
          update: { contentType: body.contentType, data },
        });
        const updated = await tx.product.update({
          where: {
            organizationId_id: {
              organizationId: actor.organizationId,
              id: productId,
            },
          },
          data: { imageUpdatedAt: new Date() },
          select: { id: true, imageUpdatedAt: true },
        });
        await this.domain.audit(tx, actor, 'product.image_saved', productId);
        return updated;
      },
    );
  }

  remove(actor: Actor, productId: string) {
    return this.domain.run(
      actor,
      'manage',
      'product.image_remove',
      { productId },
      async (tx) => {
        await tx.productImage.deleteMany({
          where: { organizationId: actor.organizationId, productId },
        });
        const updated = await tx.product.update({
          where: {
            organizationId_id: {
              organizationId: actor.organizationId,
              id: productId,
            },
          },
          data: { imageUpdatedAt: null },
          select: { id: true, imageUpdatedAt: true },
        });
        await this.domain.audit(tx, actor, 'product.image_removed', productId);
        return updated;
      },
    );
  }
}
