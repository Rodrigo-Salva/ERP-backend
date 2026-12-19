import { Injectable, NotFoundException } from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { json, PageInput, paging } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import { QuoteInput } from '../dto/sales.input';
import { SaleDocumentsService } from './sale-documents.service';
import { SalesService } from './sales.service';

/** Cotizaciones: precios de hoy por escrito. No reservan stock ni tocan la caja. */
@Injectable()
export class QuotesService {
  constructor(
    private readonly domain: DomainService,
    private readonly documents: SaleDocumentsService,
    private readonly sales: SalesService,
  ) {}

  create(actor: Actor, body: QuoteInput) {
    return this.domain.run(
      actor,
      'sell',
      'quote.create',
      body,
      async (tx, member) => {
        const { organizationId } = actor;
        const warehouse = await this.domain.warehouse(
          tx,
          actor,
          body.warehouseId,
        );
        if (
          body.customerId &&
          !(await tx.customer.findFirst({
            where: { id: body.customerId, organizationId, archivedAt: null },
          }))
        )
          throw new NotFoundException('Cliente no encontrado');
        const settings = await tx.organization.findUniqueOrThrow({
          where: { id: organizationId },
        });
        const lines = await this.sales.priceLines(
          tx,
          actor,
          member,
          body.lines,
          settings,
          body.customerId,
        );
        const counter = await tx.documentCounter.upsert({
          where: {
            organizationId_namespace: { organizationId, namespace: 'QUOTE' },
          },
          create: { organizationId, namespace: 'QUOTE', value: 1 },
          update: { value: { increment: 1 } },
        });
        const quote = await tx.quote.create({
          data: {
            organizationId,
            branchId: warehouse.branchId,
            customerId: body.customerId,
            actorId: actor.userId,
            folio: `C-${String(counter.value).padStart(8, '0')}`,
            taxRate: settings.taxRate,
            taxIncluded: settings.taxIncluded,
            ...this.documents.totals(lines),
            // La presentación permite volver a cargar la cotización en el carrito.
            lines: json<Prisma.InputJsonValue>(
              lines.map((line, index) => ({
                ...line,
                organizationId: undefined,
                presentationId: body.lines[index]!.presentationId,
              })),
            ),
            validUntil: new Date(Date.now() + body.validDays * 86_400_000),
          },
        });
        await this.domain.audit(tx, actor, 'quote.created', quote.id);
        return quote;
      },
    );
  }

  /** Las más recientes de las sucursales del usuario. */
  async list(actor: Actor, q: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'sell');
    const scope = await this.domain.scope(actor, q.branchId);
    const items = await this.domain.db.quote.findMany({
      where: scope.where,
      include: { customer: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      ...paging(q),
    });
    return { items, page: q.page, limit: q.limit };
  }
}
