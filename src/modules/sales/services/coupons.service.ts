import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { CouponInput, CouponPatch } from '../dto/coupon.input';

/** Cupones de descuento: un código que da un porcentaje en toda la venta. */
@Injectable()
export class CouponsService {
  constructor(private readonly domain: DomainService) {}

  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    return {
      items: await this.domain.db.coupon.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [
          { archivedAt: { sort: 'asc', nulls: 'first' } },
          { code: 'asc' },
        ],
      }),
    };
  }

  create(actor: Actor, body: CouponInput) {
    return this.domain.run(
      actor,
      'manage',
      'coupon.create',
      body,
      async (tx) => {
        if (
          await tx.coupon.findFirst({
            where: { organizationId: actor.organizationId, code: body.code },
          })
        )
          throw new ConflictException('Ya existe un cupón con ese código');
        const coupon = await tx.coupon.create({
          data: {
            organizationId: actor.organizationId,
            code: body.code,
            percent: body.percent,
            validFrom: body.validFrom ? new Date(body.validFrom) : null,
            validUntil: body.validUntil ? new Date(body.validUntil) : null,
            maxUses: body.maxUses ?? null,
          },
        });
        await this.domain.audit(tx, actor, 'coupon.created', coupon.id);
        return coupon;
      },
    );
  }

  archive(actor: Actor, id: string, body: CouponPatch) {
    return this.domain.run(
      actor,
      'manage',
      `coupon.archive:${id}`,
      body,
      async (tx) => {
        const found = await tx.coupon.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!found) throw new NotFoundException('Cupón no encontrado');
        const coupon = await tx.coupon.update({
          where: { id },
          data: { archivedAt: body.archived ? new Date() : null },
        });
        await this.domain.audit(tx, actor, 'coupon.archived', id, {
          archived: body.archived,
        });
        return coupon;
      },
    );
  }

  /** Cupón vigente y con usos disponibles para el código dado; lanza si no sirve. */
  async redeemable(
    tx: Prisma.TransactionClient,
    organizationId: string,
    code: string,
    now = new Date(),
  ) {
    const coupon = await tx.coupon.findFirst({
      where: {
        organizationId,
        code: code.trim().toUpperCase(),
        archivedAt: null,
      },
    });
    const today = new Date(now.toISOString().slice(0, 10));
    if (
      !coupon ||
      (coupon.validFrom && coupon.validFrom > today) ||
      (coupon.validUntil && coupon.validUntil < today) ||
      (coupon.maxUses !== null && coupon.uses >= coupon.maxUses)
    )
      throw new ConflictException('El cupón no es válido o ya venció');
    return coupon;
  }

  /** Gasta un uso al confirmar la venta; falla si otro lo gastó antes (tope de usos). */
  async consume(tx: Prisma.TransactionClient, couponId: string) {
    const coupon = await tx.coupon.findUniqueOrThrow({
      where: { id: couponId },
    });
    const claimed = await tx.coupon.updateMany({
      where: {
        id: couponId,
        archivedAt: null,
        ...(coupon.maxUses !== null ? { uses: { lt: coupon.maxUses } } : {}),
      },
      data: { uses: { increment: 1 } },
    });
    if (claimed.count !== 1)
      throw new ConflictException('El cupón ya no tiene usos disponibles');
  }
}
