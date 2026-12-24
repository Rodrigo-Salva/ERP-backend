import { Injectable } from '@nestjs/common';
import { Actor } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';

export type DeliveryEventKind =
  'ASSIGNED' | 'ON_THE_WAY' | 'FAILED' | 'DELIVERED' | 'CANCELLED';

/** Anota cada paso de un pedido a domicilio; lo usan reparto, separados y ventas. */
@Injectable()
export class DeliveryEventsService {
  record(
    tx: Prisma.TransactionClient,
    actor: Actor,
    layawayId: string,
    kind: DeliveryEventKind,
    courierId: string | null,
    note?: string,
  ) {
    return tx.deliveryEvent.create({
      data: {
        organizationId: actor.organizationId,
        layawayId,
        kind,
        courierId,
        actorId: actor.userId,
        note: note ?? null,
      },
    });
  }
}
