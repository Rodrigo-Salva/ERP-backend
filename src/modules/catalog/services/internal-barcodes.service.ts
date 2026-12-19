import { Injectable } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';

/** Dígito de control de un EAN-13 a partir de sus 12 primeros dígitos. */
export function ean13Check(twelve: string) {
  const sum = [...twelve].reduce(
    (total, digit, i) => total + Number(digit) * (i % 2 === 0 ? 1 : 3),
    0,
  );
  return String((10 - (sum % 10)) % 10);
}

/**
 * Códigos de barras propios para lo que no trae uno. El prefijo 20 está reservado por GS1
 * para uso interno de cada tienda, así que no choca con productos de fábrica.
 */
@Injectable()
export class InternalBarcodesService {
  constructor(private readonly domain: DomainService) {}

  generate(actor: Actor) {
    return this.domain.run(
      actor,
      'manage',
      'product.barcodes',
      {},
      async (tx) => {
        const { organizationId } = actor;
        const variants = await tx.productVariant.findMany({
          where: { organizationId, barcode: null, archivedAt: null },
          orderBy: { createdAt: 'asc' },
          take: 200,
          select: { id: true },
        });
        let assigned = 0;
        for (const variant of variants) {
          for (let attempt = 0; attempt < 5; attempt++) {
            const counter = await tx.documentCounter.upsert({
              where: {
                organizationId_namespace: {
                  organizationId,
                  namespace: 'BARCODE',
                },
              },
              create: { organizationId, namespace: 'BARCODE', value: 1 },
              update: { value: { increment: 1 } },
            });
            const body = `20${String(counter.value).padStart(10, '0')}`;
            const code = body + ean13Check(body);
            const taken = await tx.productVariant.findFirst({
              where: { organizationId, barcode: code },
              select: { id: true },
            });
            if (taken) continue;
            await tx.productVariant.update({
              where: { id: variant.id },
              data: { barcode: code },
            });
            assigned += 1;
            break;
          }
        }
        await this.domain.audit(tx, actor, 'product.barcodes', organizationId, {
          assigned,
        });
        return { assigned, remaining: Math.max(0, variants.length - assigned) };
      },
    );
  }
}
