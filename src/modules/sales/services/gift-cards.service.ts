import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { localClock } from '../../../common/domain/time';
import { Prisma } from '../../../generated/prisma/client';
import { CashService } from '../../cash/services/cash.service';
import { GiftCardInput } from '../dto/gift-card.input';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => {
  const bytes = randomBytes(8);
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]);
  return `GC-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
};

/** Tarjetas de regalo: se venden, se consultan y se usan como medio de pago. */
@Injectable()
export class GiftCardsService {
  constructor(
    private readonly domain: DomainService,
    private readonly cash: CashService,
  ) {}

  private async balances(
    tx: Prisma.TransactionClient,
    organizationId: string,
    ids: string[],
  ) {
    const rows = await tx.giftCardMovement.groupBy({
      by: ['giftCardId'],
      where: { organizationId, giftCardId: { in: ids } },
      _sum: { amount: true },
    });
    return new Map(
      rows.map((r) => [r.giftCardId, new Prisma.Decimal(r._sum.amount ?? 0)]),
    );
  }

  private view(
    card: {
      id: string;
      code: string;
      initialAmount: Prisma.Decimal;
      expiresAt: Date | null;
      customerId: string | null;
      createdAt: Date;
    },
    balance: Prisma.Decimal,
    today: string,
  ) {
    const expires = card.expiresAt?.toISOString().slice(0, 10) ?? null;
    return {
      id: card.id,
      code: card.code,
      initialAmount: card.initialAmount,
      balance,
      expiresAt: expires,
      expired: expires !== null && expires < today,
      customerId: card.customerId,
      createdAt: card.createdAt,
    };
  }

  private async today(organizationId: string) {
    const org = await this.domain.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    return localClock(new Date(), org.timeZone).day;
  }

  async list(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'read');
    const cards = await this.domain.db.giftCard.findMany({
      where: { organizationId: actor.organizationId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const balances = await this.balances(
      this.domain.db,
      actor.organizationId,
      cards.map((c) => c.id),
    );
    const today = await this.today(actor.organizationId);
    return cards.map((c) =>
      this.view(c, balances.get(c.id) ?? new Prisma.Decimal(0), today),
    );
  }

  /** Consulta por código (lo que lee el cajero antes de cobrar). */
  async lookup(actor: Actor, code: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const card = await this.domain.db.giftCard.findFirst({
      where: {
        organizationId: actor.organizationId,
        code: code.trim().toUpperCase(),
      },
    });
    if (!card) throw new NotFoundException('Tarjeta de regalo no encontrada');
    const balances = await this.balances(this.domain.db, actor.organizationId, [
      card.id,
    ]);
    return this.view(
      card,
      balances.get(card.id) ?? new Prisma.Decimal(0),
      await this.today(actor.organizationId),
    );
  }

  issue(actor: Actor, body: GiftCardInput) {
    return this.domain.run(
      actor,
      'sell',
      'gift-card.issue',
      body,
      async (tx) => {
        const org = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
        });
        const value = this.domain.money(body.amount, org.moneyPrecision);
        if (value.lte(0))
          throw new BadRequestException('El monto debe ser mayor que cero');
        if (
          body.expiresAt &&
          body.expiresAt < localClock(new Date(), org.timeZone).day
        )
          throw new BadRequestException('La fecha de vencimiento ya pasó');
        const method = await tx.paymentMethod.findFirst({
          where: {
            id: body.methodId,
            organizationId: actor.organizationId,
            archivedAt: null,
          },
        });
        if (!method)
          throw new NotFoundException('Método de pago no encontrado');
        if (['REWARDS', 'DEPOSIT', 'GIFT'].includes(method.code))
          throw new BadRequestException(
            'La tarjeta se paga con efectivo, tarjeta bancaria o similar',
          );
        if (body.customerId) {
          const customer = await tx.customer.count({
            where: {
              id: body.customerId,
              organizationId: actor.organizationId,
            },
          });
          if (!customer) throw new NotFoundException('Cliente no encontrado');
        }
        const card = await tx.giftCard.create({
          data: {
            organizationId: actor.organizationId,
            code: newCode(),
            initialAmount: value,
            expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
            customerId: body.customerId ?? null,
          },
        });
        await tx.giftCardMovement.create({
          data: {
            organizationId: actor.organizationId,
            giftCardId: card.id,
            kind: 'ISSUE',
            amount: value,
            actorId: actor.userId,
          },
        });
        // La tarjeta pagada en efectivo entra al cajón; no es una venta de productos.
        if (method.isCash) {
          if (!body.cashSessionId)
            throw new BadRequestException(
              'Selecciona una caja abierta para cobrar la tarjeta',
            );
          await this.cash.movement(
            tx,
            actor,
            body.cashSessionId,
            value,
            'GIFT_CARD',
            card.id,
            `Venta de tarjeta de regalo ${card.code}`,
          );
        }
        await this.domain.audit(tx, actor, 'gift-card.issued', card.id, {
          code: card.code,
          amount: value,
        });
        return this.view(card, value, localClock(new Date(), org.timeZone).day);
      },
    );
  }

  /**
   * Descuenta de una tarjeta dentro de la transacción del cobro. Bloquea la fila para que dos
   * cobros simultáneos no gasten el mismo saldo.
   */
  async redeem(
    tx: Prisma.TransactionClient,
    actor: Actor,
    saleId: string,
    code: string,
    requested: Prisma.Decimal,
    timeZone: string,
  ) {
    const found = await tx.giftCard.findFirst({
      where: {
        organizationId: actor.organizationId,
        code: code.trim().toUpperCase(),
      },
    });
    if (!found) throw new NotFoundException('Tarjeta de regalo no encontrada');
    await tx.$queryRaw`SELECT id FROM "GiftCard" WHERE id = ${found.id}::uuid FOR UPDATE`;
    const balance =
      (await this.balances(tx, actor.organizationId, [found.id])).get(
        found.id,
      ) ?? new Prisma.Decimal(0);
    const today = localClock(new Date(), timeZone).day;
    if (found.expiresAt && found.expiresAt.toISOString().slice(0, 10) < today)
      throw new ConflictException({
        code: 'GIFT_CARD_EXPIRED',
        message: 'La tarjeta de regalo está vencida',
      });
    if (requested.gt(balance))
      throw new ConflictException({
        code: 'GIFT_CARD_BALANCE',
        message: `La tarjeta solo tiene ${balance.toString()} de saldo`,
      });
    await tx.giftCardMovement.create({
      data: {
        organizationId: actor.organizationId,
        giftCardId: found.id,
        kind: 'USE',
        amount: requested.negated(),
        saleId,
        actorId: actor.userId,
      },
    });
    return found;
  }
}
