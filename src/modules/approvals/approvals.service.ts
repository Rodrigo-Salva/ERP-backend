import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../common/domain/domain.service';
import { PasswordService } from '../auth/services/password.service';

/** PIN con el que un encargado aprueba lo que un cajero no puede hacer solo. */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly domain: DomainService,
    private readonly passwords: PasswordService,
  ) {}

  async status(actor: Actor) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const member = await this.domain.db.membership.findFirstOrThrow({
      where: { organizationId: actor.organizationId, userId: actor.userId },
      select: { approvalPinHash: true },
    });
    return { configured: member.approvalPinHash !== null };
  }

  /** Fija el PIN propio (`null` lo quita). Nunca se guarda ni se audita el PIN. */
  set(actor: Actor, pin: string | null) {
    return this.domain.run(
      actor,
      'manage',
      'approval.pin',
      { configured: pin !== null },
      async (tx) => {
        await tx.membership.updateMany({
          where: { organizationId: actor.organizationId, userId: actor.userId },
          data: {
            approvalPinHash: pin ? await this.passwords.hash(pin) : null,
          },
        });
        await this.domain.audit(
          tx,
          actor,
          pin ? 'approval.pin-set' : 'approval.pin-cleared',
          actor.userId,
        );
        return { configured: pin !== null };
      },
    );
  }
}
