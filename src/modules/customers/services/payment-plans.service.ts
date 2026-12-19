import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { installmentStatus, PlanInput } from '../dto/payment-plan.input';

type Stored = Array<{ dueOn: string; amount: string }>;

/** Calendario de cuotas de un cliente que debe. */
@Injectable()
export class PaymentPlansService {
  constructor(private readonly domain: DomainService) {}

  /** Plan vigente del cliente con el estado de cada cuota, o null si no tiene. */
  async current(actor: Actor, customerId: string) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const plan = await this.domain.db.paymentPlan.findFirst({
      where: {
        organizationId: actor.organizationId,
        customerId,
        archivedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!plan) return { plan: null };
    const paid = await this.domain.db.customerPayment.aggregate({
      where: {
        organizationId: actor.organizationId,
        customerId,
        createdAt: { gte: plan.createdAt },
      },
      _sum: { amount: true },
    });
    return {
      plan: {
        id: plan.id,
        createdAt: plan.createdAt,
        installments: installmentStatus(
          plan.installments as Stored,
          new Prisma.Decimal(paid._sum.amount ?? 0),
          new Date().toISOString().slice(0, 10),
        ),
      },
    };
  }

  /** Crea el plan y deja sin efecto el anterior. No puede superar lo que el cliente debe. */
  create(actor: Actor, customerId: string, body: PlanInput) {
    return this.domain.run(
      actor,
      'manage',
      `payment-plan.create:${customerId}`,
      body,
      async (tx) => {
        const customer = await tx.customer.findFirst({
          where: { id: customerId, organizationId: actor.organizationId },
        });
        if (!customer) throw new NotFoundException('Cliente no encontrado');
        const owed = await this.domain.customerBalance(
          tx,
          actor.organizationId,
          customerId,
        );
        const total = body.installments.reduce(
          (sum, i) => sum.plus(i.amount),
          new Prisma.Decimal(0),
        );
        if (owed.lte(0))
          throw new BadRequestException('El cliente no tiene deuda');
        if (total.gt(owed))
          throw new BadRequestException(
            `Las cuotas suman ${total.toString()} y el cliente debe ${owed.toString()}`,
          );
        await tx.paymentPlan.updateMany({
          where: {
            organizationId: actor.organizationId,
            customerId,
            archivedAt: null,
          },
          data: { archivedAt: new Date() },
        });
        const plan = await tx.paymentPlan.create({
          data: {
            organizationId: actor.organizationId,
            customerId,
            installments: body.installments,
            createdBy: actor.userId,
          },
        });
        await this.domain.audit(tx, actor, 'payment-plan.created', plan.id, {
          customerId,
          installments: body.installments.length,
        });
        return { id: plan.id };
      },
    );
  }
}
