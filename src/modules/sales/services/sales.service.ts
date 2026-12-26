import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dates, PageInput, paging, toText } from '../../../common/domain/input';
import {
  Membership,
  Organization,
  Prisma,
} from '../../../generated/prisma/client';
import { ExpiryService } from '../../inventory/services/expiry.service';
import { InventoryService } from '../../inventory/services/inventory.service';
import { DeliveryEventsService } from '../../deliveries/services/delivery-events.service';
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';
import { CashService } from '../../cash/services/cash.service';
import { comboDiscounts } from '../domain/combos';
import { localClock } from '../../../common/domain/time';
import { bestPromotionSaving } from '../domain/promotions';
import {
  allocateDiscount,
  lineTotals,
  promoSavings,
  round,
  taxRateOf,
} from '../domain/calculations';
import { ConfirmInput, SaleInput } from '../dto/sales.input';
import { CouponsService } from './coupons.service';
import { CombosService } from './combos.service';
import { PromotionsService } from './promotions.service';
import { GiftCardsService } from './gift-cards.service';
import { includeSale, SaleDocumentsService } from './sale-documents.service';
const escapeHtml = (text: unknown) =>
  toText(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );
/** Precio por unidad: el de mayor si la cantidad alcanza el mínimo. */
const unitPrice = (
  variant: {
    price: Prisma.Decimal;
    wholesalePrice: Prisma.Decimal | null;
    wholesaleMinQty: Prisma.Decimal | null;
  },
  quantity: Prisma.Decimal,
  wholesale = false,
  /** Precio de la lista del cliente para este artículo; gana sobre los demás. */
  listPrice?: Prisma.Decimal,
) =>
  listPrice ??
  (variant.wholesalePrice &&
  (wholesale ||
    (variant.wholesaleMinQty && quantity.gte(variant.wholesaleMinQty)))
    ? variant.wholesalePrice
    : variant.price);
const promoOf = (variant: {
  promoQty: Prisma.Decimal | null;
  promoPrice: Prisma.Decimal | null;
}) =>
  variant.promoQty && variant.promoPrice
    ? { quantity: variant.promoQty, price: variant.promoPrice }
    : null;
const lineName = (
  variant: { isDefault: boolean; name: string; product: { name: string } },
  presentation: { name: string } | null,
) =>
  [
    variant.isDefault
      ? variant.product.name
      : `${variant.product.name} - ${variant.name}`,
    ...(presentation ? [`(${presentation.name})`] : []),
  ].join(' ');
@Injectable()
export class SalesService {
  constructor(
    private readonly domain: DomainService,
    private readonly inventory: InventoryService,
    private readonly expiry: ExpiryService,
    private readonly cash: CashService,
    private readonly documents: SaleDocumentsService,
    private readonly combos: CombosService,
    private readonly promotions: PromotionsService,
    private readonly giftCards: GiftCardsService,
    private readonly whatsapp: WhatsappNotifierService,
    private readonly coupons: CouponsService,
    private readonly deliveryEvents: DeliveryEventsService,
  ) {}
  private checkDiscount(
    member: Membership,
    discount: Prisma.Decimal,
    limit: Prisma.Decimal,
    /** Un encargado ya lo aprobó con su PIN. */
    approved = false,
  ) {
    if (
      discount.gt(limit) &&
      !approved &&
      !this.domain.allowed(member, 'sales.discount')
    )
      throw new ForbiddenException({
        code: 'APPROVAL_REQUIRED',
        message: 'Descuento no autorizado: lo debe aprobar un encargado',
      });
  }
  private async checkCredit(
    tx: Prisma.TransactionClient,
    actor: Actor,
    customerId: string | null,
    credit: Prisma.Decimal,
  ) {
    if (!customerId)
      throw new BadRequestException('Para fiar, la venta necesita un cliente');
    const customer = await tx.customer.findFirstOrThrow({
      where: { id: customerId, organizationId: actor.organizationId },
    });
    if (customer.archivedAt)
      throw new ConflictException('El cliente está archivado');
    if (!customer.creditLimit) return;
    const owed = await this.domain.customerBalance(
      tx,
      actor.organizationId,
      customerId,
    );
    if (owed.plus(credit).gt(customer.creditLimit))
      throw new ConflictException(
        `El fiado supera el límite del cliente (debe ${owed.toString()} de ${customer.creditLimit.toString()})`,
      );
  }
  /** Líneas con nombre, precio vigente e importes; lo comparten ventas y cotizaciones. */
  /** Descuento fijo y lista de mayorista del cliente; sin cliente no hay beneficios. */
  private async benefits(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId?: string | null,
    couponPercent?: Prisma.Decimal,
    variantIds: string[] = [],
  ) {
    const customer = customerId
      ? await tx.customer.findFirst({
          where: { id: customerId, organizationId },
          select: {
            discountRate: true,
            wholesale: true,
            priceListId: true,
            group: {
              select: {
                discountRate: true,
                wholesale: true,
                priceListId: true,
              },
            },
          },
        })
      : null;
    // La lista propia del cliente gana sobre la de su grupo; una archivada ya no cuenta.
    const priceListId = customer?.priceListId ?? customer?.group?.priceListId;
    const listPrices = new Map<string, Prisma.Decimal>();
    if (priceListId && variantIds.length) {
      const items = await tx.priceListItem.findMany({
        where: {
          organizationId,
          priceListId,
          variantId: { in: variantIds },
          list: { archivedAt: null },
        },
        select: { variantId: true, price: true },
      });
      for (const item of items) listPrices.set(item.variantId, item.price);
    }
    return {
      listPrices,
      discountRate: Prisma.Decimal.max(
        customer?.discountRate ?? 0,
        customer?.group?.discountRate ?? 0,
        couponPercent ?? 0,
      ),
      wholesale: Boolean(customer?.wholesale || customer?.group?.wholesale),
    };
  }
  async priceLines(
    tx: Prisma.TransactionClient,
    actor: Actor,
    member: Membership,
    input: SaleInput['lines'],
    settings: Organization,
    customerId?: string | null,
    couponPercent?: Prisma.Decimal,
    /** Descuento de monto fijo sobre toda la venta; se reparte entre las líneas. */
    totalDiscount?: Prisma.Decimal,
    approved = false,
  ) {
    const benefits = await this.benefits(
      tx,
      actor.organizationId,
      customerId,
      couponPercent,
      input.map((l) => l.variantId),
    );
    if (
      new Set(input.map((l) => `${l.variantId}:${l.presentationId ?? ''}`))
        .size !== input.length
    )
      throw new BadRequestException('Artículo duplicado');
    const drafts = [];
    // Impuesto de cada línea: el del producto, o el general si no tiene uno propio.
    const taxRates: Prisma.Decimal[] = [];
    for (const line of input) {
      const variant = await this.domain.variant(
        tx,
        actor.organizationId,
        line.variantId,
      );
      const presentation = line.presentationId
        ? await tx.productPresentation.findFirst({
            where: {
              id: line.presentationId,
              organizationId: actor.organizationId,
              variantId: variant.id,
              archivedAt: null,
            },
          })
        : null;
      if (line.presentationId && !presentation)
        throw new NotFoundException('Presentación no encontrada');
      // Las cajas y paquetes se venden enteros.
      const quantity = this.domain.quantity(
        line.quantity,
        presentation ? 0 : variant.product.unit.precision,
      );
      const price =
        presentation?.price ??
        unitPrice(
          variant,
          quantity,
          benefits.wholesale,
          benefits.listPrices.get(variant.id),
        );
      const discountRate = Prisma.Decimal.max(
        new Prisma.Decimal(line.discountRate),
        benefits.discountRate,
      );
      this.checkDiscount(
        member,
        discountRate,
        Prisma.Decimal.max(settings.discountLimit, benefits.discountRate),
        approved,
      );
      taxRates.push(taxRateOf(variant.product, settings));
      drafts.push({
        organizationId: actor.organizationId,
        variantId: variant.id,
        sku: variant.sku,
        name: lineName(variant, presentation),
        factor: presentation?.factor ?? new Prisma.Decimal(1),
        quantity,
        price,
        discountRate,
        // La promoción es de la unidad suelta, no de cajas ni paquetes.
        promo: presentation ? null : promoOf(variant),
      });
    }
    const combos = comboDiscounts(
      drafts,
      await this.combos.active(tx, actor.organizationId),
      settings.moneyPrecision,
    );
    const settled = [...drafts];
    // Promociones programadas vigentes ahora (hora de la tienda); solo para unidades sueltas.
    const rules = await this.promotions.active(tx, actor.organizationId);
    const clock = localClock(new Date(), settings.timeZone);
    const cuts = settled.map((line) =>
      line.factor.eq(1)
        ? bestPromotionSaving(
            rules,
            clock,
            line.variantId,
            line.price,
            line.quantity,
            settings.moneyPrecision,
          )
        : new Prisma.Decimal(0),
    );
    const priced = (extras?: Prisma.Decimal[]) =>
      settled.map(({ promo, ...line }, index) => {
        // La promoción programada reemplaza a la promo propia del artículo si ahorra más.
        const own = round(
          promoSavings(line.price, line.quantity, promo),
          settings.moneyPrecision,
        );
        const useCut = cuts[index]!.gt(own);
        return {
          ...line,
          taxRate: taxRates[index]!,
          ...lineTotals(
            line.price,
            line.quantity,
            line.discountRate,
            taxRates[index]!,
            settings.taxIncluded,
            settings.moneyPrecision,
            useCut ? null : promo,
            combos[index]!.plus(useCut ? cuts[index]! : 0),
            extras?.[index],
          ),
        };
      });
    const first = priced();
    if (!totalDiscount?.gt(0)) return first;
    // El descuento de monto fijo se reparte sobre lo que vale cada línea ya descontada.
    const nets = first.map((l) => l.gross.minus(l.discount));
    const sum = nets.reduce((a, b) => a.plus(b), new Prisma.Decimal(0));
    if (totalDiscount.gt(sum))
      throw new BadRequestException('El descuento supera el total de la venta');
    this.checkDiscount(
      member,
      totalDiscount.div(sum).mul(100),
      Prisma.Decimal.max(settings.discountLimit, benefits.discountRate),
      approved,
    );
    return priced(
      allocateDiscount(nets, totalDiscount, settings.moneyPrecision),
    );
  }
  create(actor: Actor, body: SaleInput) {
    return this.domain.run(actor, 'sell', 'sale.create', body, (tx, member) =>
      this.createIn(tx, actor, member, body),
    );
  }
  /** Crea el borrador dentro de una transacción ya abierta (la usan las citas al cobrar). */
  async createIn(
    tx: Prisma.TransactionClient,
    actor: Actor,
    member: Membership,
    body: SaleInput,
  ) {
    const warehouse = await this.domain.warehouse(tx, actor, body.warehouseId);
    const cash = await this.cash.session(tx, actor, body.cashSessionId);
    if (cash.branchId !== warehouse.branchId)
      throw new BadRequestException(
        'Caja y almacén deben pertenecer a la misma sucursal',
      );
    if (
      body.customerId &&
      !(await tx.customer.findFirst({
        where: {
          id: body.customerId,
          organizationId: actor.organizationId,
          archivedAt: null,
        },
      }))
    )
      throw new NotFoundException('Cliente no encontrado');
    const settings = await tx.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
    });
    if (body.quoteId) {
      const quote = await tx.quote.findFirst({
        where: { id: body.quoteId, organizationId: actor.organizationId },
      });
      if (!quote) throw new NotFoundException('Cotización no encontrada');
      if (quote.acceptedAt)
        throw new ConflictException('La cotización ya fue aceptada');
      if (quote.validUntil.getTime() < Date.now())
        throw new ConflictException('La cotización ya venció');
    }
    const coupon = body.couponCode
      ? await this.coupons.redeemable(tx, actor.organizationId, body.couponCode)
      : null;
    // Un encargado puede aprobar con su PIN un descuento que el cajero no puede dar solo.
    const approvedById = body.approvalPin
      ? await this.domain.approve(actor, body.approvalPin)
      : null;
    const lines = await this.priceLines(
      tx,
      actor,
      member,
      body.lines,
      settings,
      body.customerId,
      coupon?.percent,
      body.totalDiscount
        ? this.domain.money(body.totalDiscount, settings.moneyPrecision)
        : undefined,
      approvedById !== null,
    );
    const created = await tx.sale.create({
      data: {
        approvedById,
        couponId: coupon?.id,
        quoteId: body.quoteId,
        organizationId: actor.organizationId,
        branchId: warehouse.branchId,
        warehouseId: warehouse.id,
        cashSessionId: cash.id,
        customerId: body.customerId,
        actorId: actor.userId,
        currency: settings.currency,
        moneyPrecision: settings.moneyPrecision,
        taxRate: settings.taxRate,
        taxIncluded: settings.taxIncluded,
        storeSnapshot: { name: settings.name, timeZone: settings.timeZone },
        ...this.documents.totals(lines),
      },
    });
    await tx.saleLine.createMany({
      data: lines.map((line) => ({ ...line, saleId: created.id })),
    });
    const sale = await tx.sale.findUniqueOrThrow({
      where: { id: created.id },
      include: includeSale,
    });
    await this.domain.audit(tx, actor, 'sale.created', sale.id);
    return this.documents.view(sale, this.domain.costs(member));
  }
  async confirm(actor: Actor, id: string, body: ConfirmInput, key?: string) {
    const original = await this.documents.document(actor, id);
    const confirmed = await this.domain.run(
      actor,
      'sell',
      `sale.confirm:${id}`,
      body,
      (tx, member) => this.confirmIn(tx, actor, member, id, body),
      { branchId: original.sale.branchId, idempotent: true, key },
    );
    // Con la venta ya confirmada, avisos opcionales por WhatsApp (nunca la afectan).
    await this.whatsapp.saleReceipt(actor, id);
    await this.whatsapp.lowStockAfterSale(actor, id);
    return confirmed;
  }
  /** Confirma la venta dentro de una transacción ya abierta (también la usan las citas). */
  async confirmIn(
    tx: Prisma.TransactionClient,
    actor: Actor,
    member: Membership,
    id: string,
    body: ConfirmInput,
  ) {
    const { sale } = await this.documents.document(actor, id, tx);
    if (sale.status !== 'DRAFT')
      throw new ConflictException('La venta ya fue confirmada o cancelada');
    await this.cash.session(tx, actor, sale.cashSessionId);
    const settings = await tx.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
    });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: sale.branchId },
    });
    const totals = [];
    // Lo apartado para otros clientes no se puede vender a un tercero.
    const held = await tx.$queryRaw<
      Array<{ variantId: string; quantity: string }>
    >`
          SELECT l->>'variantId' AS "variantId",
            SUM((l->>'quantity')::numeric * COALESCE((l->>'factor')::numeric, 1))::text AS quantity
          FROM "Layaway" y, jsonb_array_elements(y.lines) l
          WHERE y."organizationId"=${actor.organizationId}::uuid
            AND y."warehouseId"=${sale.warehouseId}::uuid AND y.status='OPEN'
            AND (${body.layawayId ?? null}::uuid IS NULL OR y.id <> ${body.layawayId ?? null}::uuid)
          GROUP BY 1`;
    if (held.length && !settings.allowNegativeStock) {
      const reserved = new Map(
        held.map((h) => [h.variantId, new Prisma.Decimal(h.quantity)]),
      );
      const wanted = new Map<string, Prisma.Decimal>();
      for (const line of sale.lines)
        wanted.set(
          line.variantId,
          (wanted.get(line.variantId) ?? new Prisma.Decimal(0)).plus(
            line.quantity.mul(line.factor),
          ),
        );
      for (const [variantId, quantity] of wanted) {
        const hold = reserved.get(variantId);
        if (!hold) continue;
        const balance = await tx.inventoryBalance.findUnique({
          where: {
            organizationId_warehouseId_variantId: {
              organizationId: actor.organizationId,
              warehouseId: sale.warehouseId,
              variantId,
            },
          },
        });
        if (
          (balance?.quantity ?? new Prisma.Decimal(0)).minus(hold).lt(quantity)
        )
          throw new ConflictException(
            'Ese stock está apartado para otro cliente',
          );
      }
    }
    const saleCoupon = sale.couponId
      ? await tx.coupon.findUniqueOrThrow({ where: { id: sale.couponId } })
      : null;
    if (saleCoupon) await this.coupons.consume(tx, saleCoupon.id);
    const benefits = await this.benefits(
      tx,
      actor.organizationId,
      sale.customerId,
      saleCoupon?.percent,
      sale.lines.map((l) => l.variantId),
    );
    // Primero se fijan los precios vigentes: los combos dependen de todas las líneas.
    const current: Array<{
      variant: Awaited<ReturnType<DomainService['variant']>>;
      presentation: Prisma.ProductPresentationGetPayload<object> | null;
      price: Prisma.Decimal;
    }> = [];
    for (const line of sale.lines) {
      const variant = await this.domain.variant(
        tx,
        actor.organizationId,
        line.variantId,
      );
      this.checkDiscount(
        member,
        line.discountRate,
        Prisma.Decimal.max(settings.discountLimit, benefits.discountRate),
        sale.approvedById !== null,
      );
      const presentation = line.factor.eq(1)
        ? null
        : await tx.productPresentation.findFirst({
            where: {
              organizationId: actor.organizationId,
              variantId: variant.id,
              factor: line.factor,
              archivedAt: null,
            },
          });
      if (!line.factor.eq(1) && !presentation)
        throw new ConflictException('La presentación ya no está disponible');
      current.push({
        variant,
        presentation,
        price:
          presentation?.price ??
          unitPrice(
            variant,
            line.quantity,
            benefits.wholesale,
            benefits.listPrices.get(variant.id),
          ),
      });
    }
    const comboCuts = comboDiscounts(
      sale.lines.map((line, index) => ({
        variantId: line.variantId,
        factor: line.factor,
        quantity: line.quantity,
        price: current[index]!.price,
      })),
      await this.combos.active(tx, actor.organizationId),
      settings.moneyPrecision,
    );
    const rules = await this.promotions.active(tx, actor.organizationId);
    const clock = localClock(new Date(), settings.timeZone);
    for (const [index, line] of sale.lines.entries()) {
      const { variant, presentation, price } = current[index]!;
      const ownPromo = presentation ? null : promoOf(variant);
      const cut = line.factor.eq(1)
        ? bestPromotionSaving(
            rules,
            clock,
            line.variantId,
            price,
            line.quantity,
            settings.moneyPrecision,
          )
        : new Prisma.Decimal(0);
      const useCut = cut.gt(
        round(
          promoSavings(price, line.quantity, ownPromo),
          settings.moneyPrecision,
        ),
      );
      const calculated = lineTotals(
        price,
        line.quantity,
        line.discountRate,
        taxRateOf(variant.product, settings),
        settings.taxIncluded,
        settings.moneyPrecision,
        useCut ? null : ownPromo,
        comboCuts[index]!.plus(useCut ? cut : 0),
        line.extraDiscount,
      );
      totals.push(calculated);
      // Con la opción encendida, no se vende un artículo que tenga unidades vencidas.
      if (settings.blockExpiredSales && !variant.product.isService) {
        const expired = await this.expiry.expiredUnits(
          tx,
          actor.organizationId,
          sale.warehouseId,
          line.variantId,
        );
        if (expired.gt(0))
          throw new ConflictException({
            code: 'EXPIRED_STOCK',
            message: `«${line.name}» tiene ${expired.toString()} unidades vencidas: dalas de baja antes de venderlo.`,
          });
      }
      // Un servicio no tiene existencias: no mueve el inventario ni tiene costo.
      const moved = variant.product.isService
        ? { unitCost: new Prisma.Decimal(0) }
        : await this.inventory.move(
            tx,
            actor,
            member,
            sale.warehouseId,
            line.variantId,
            line.quantity.mul(line.factor).negated(),
            'SALE',
            sale.id,
            'Venta confirmada',
          );
      await tx.saleLine.update({
        where: { id: line.id },
        data: {
          ...calculated,
          taxRate: taxRateOf(variant.product, settings),
          price,
          sku: variant.sku,
          name: lineName(variant, presentation),
          // Costo por unidad vendida (una caja cuesta lo que sus unidades).
          cost: moved.unitCost.mul(line.factor),
        },
      });
    }
    const sum = this.documents.totals(totals);
    // Precios o impuestos pudieron cambiar desde el borrador: no se cobra un total
    // distinto del que vio el cajero. El error revierte los movimientos anteriores.
    if (body.expectedTotal && !sum.total.eq(body.expectedTotal))
      throw new ConflictException({
        code: 'SALE_TOTAL_CHANGED',
        message:
          'El total cambió desde que se preparó el cobro. Revisa el nuevo importe.',
      });
    let tendered = new Prisma.Decimal(0);
    let cashTotal = new Prisma.Decimal(0);
    if (
      new Set(body.payments.map((p) => p.methodId)).size !==
      body.payments.length
    )
      throw new BadRequestException('Método de pago duplicado');
    for (const payment of body.payments) {
      const method = await tx.paymentMethod.findFirst({
        where: {
          id: payment.methodId,
          organizationId: actor.organizationId,
          archivedAt: null,
        },
      });
      if (!method) throw new NotFoundException('Método de pago no encontrado');
      // Los puntos solo se usan con `rewards`, que revisa el saldo del cliente.
      if (['REWARDS', 'DEPOSIT', 'GIFT'].includes(method.code))
        throw new BadRequestException(
          'Los puntos, los adelantos y las tarjetas de regalo se aplican con su propio campo',
        );
      const amount = this.domain.money(payment.amount, settings.moneyPrecision);
      tendered = tendered.plus(amount);
      if (method.isCash) cashTotal = cashTotal.plus(amount);
      if (method.requiresReference && !payment.reference)
        throw new BadRequestException(
          `${method.name} requiere el número de operación`,
        );
      await tx.payment.create({
        data: {
          organizationId: actor.organizationId,
          saleId: id,
          methodId: method.id,
          methodName: method.name,
          isCash: method.isCash,
          reference: payment.reference ?? null,
          amount,
        },
      });
    }
    if (body.rewards && new Prisma.Decimal(body.rewards).gt(0)) {
      if (!sale.customerId)
        throw new BadRequestException(
          'Para usar puntos, la venta necesita un cliente',
        );
      const redeem = this.domain.money(body.rewards, settings.moneyPrecision);
      const { balance } = await this.domain.customerRewards(
        tx,
        actor.organizationId,
        sale.customerId,
      );
      if (redeem.gt(balance))
        throw new ConflictException(
          `El cliente solo tiene ${balance.toString()} en puntos`,
        );
      if (redeem.gt(sum.total))
        throw new BadRequestException(
          'Los puntos superan el total de la venta',
        );
      // El método de puntos se crea la primera vez que se usa.
      const method = await tx.paymentMethod.upsert({
        where: {
          organizationId_code: {
            organizationId: actor.organizationId,
            code: 'REWARDS',
          },
        },
        create: {
          organizationId: actor.organizationId,
          code: 'REWARDS',
          name: 'Puntos',
          isCash: false,
        },
        update: {},
      });
      await tx.payment.create({
        data: {
          organizationId: actor.organizationId,
          saleId: id,
          methodId: method.id,
          methodName: method.name,
          isCash: false,
          amount: redeem,
        },
      });
      tendered = tendered.plus(redeem);
    }
    if (body.giftCard) {
      const used = this.domain.money(
        body.giftCard.amount,
        settings.moneyPrecision,
      );
      if (used.lte(0))
        throw new BadRequestException(
          'El monto de la tarjeta debe ser mayor que cero',
        );
      if (used.gt(sum.total))
        throw new BadRequestException(
          'La tarjeta de regalo supera el total de la venta',
        );
      await this.giftCards.redeem(
        tx,
        actor,
        id,
        body.giftCard.code,
        used,
        settings.timeZone,
      );
      const method = await tx.paymentMethod.upsert({
        where: {
          organizationId_code: {
            organizationId: actor.organizationId,
            code: 'GIFT',
          },
        },
        create: {
          organizationId: actor.organizationId,
          code: 'GIFT',
          name: 'Tarjeta de regalo',
          isCash: false,
        },
        update: {},
      });
      await tx.payment.create({
        data: {
          organizationId: actor.organizationId,
          saleId: id,
          methodId: method.id,
          methodName: method.name,
          isCash: false,
          amount: used,
        },
      });
      tendered = tendered.plus(used);
    }
    if (body.layawayId) {
      const layaway = await tx.layaway.findFirst({
        where: { id: body.layawayId, organizationId: actor.organizationId },
      });
      if (!layaway || layaway.status !== 'OPEN')
        throw new ConflictException('El separado ya fue entregado o cancelado');
      if (layaway.customerId !== sale.customerId)
        throw new BadRequestException(
          'La venta debe ser del mismo cliente del separado',
        );
      const advance = new Prisma.Decimal(
        (
          await tx.layawayPayment.aggregate({
            where: {
              organizationId: actor.organizationId,
              layawayId: layaway.id,
            },
            _sum: { amount: true },
          })
        )._sum.amount ?? 0,
      );
      if (advance.gt(sum.total))
        throw new ConflictException(
          'El adelanto es mayor que el total actual de la venta',
        );
      if (advance.gt(0)) {
        // El adelanto ya entró a la caja cuando se recibió: aquí no la vuelve a tocar.
        const method = await tx.paymentMethod.upsert({
          where: {
            organizationId_code: {
              organizationId: actor.organizationId,
              code: 'DEPOSIT',
            },
          },
          create: {
            organizationId: actor.organizationId,
            code: 'DEPOSIT',
            name: 'Adelanto',
            isCash: false,
          },
          update: {},
        });
        await tx.payment.create({
          data: {
            organizationId: actor.organizationId,
            saleId: id,
            methodId: method.id,
            methodName: method.name,
            isCash: false,
            amount: advance,
          },
        });
        tendered = tendered.plus(advance);
      }
      await tx.layaway.update({
        where: { id: layaway.id },
        data: { status: 'DELIVERED', saleId: id },
      });
      if (layaway.delivery)
        await this.deliveryEvents.record(
          tx,
          actor,
          layaway.id,
          'DELIVERED',
          layaway.courierId,
        );
    }
    const tip = this.domain.money(body.tip ?? '0', settings.moneyPrecision);
    // La propina no se fía: tiene que estar cubierta por lo que paga el cliente ahora.
    if (tip.gt(0) && tendered.lt(tip))
      throw new BadRequestException('La propina se paga en el momento');
    let change = tendered.minus(sum.total).minus(tip);
    let credit = new Prisma.Decimal(0);
    if (body.credit && change.lt(0)) {
      credit = change.negated();
      change = new Prisma.Decimal(0);
      await this.checkCredit(tx, actor, sale.customerId, credit);
    }
    if (change.lt(0) || change.gt(cashTotal))
      throw new BadRequestException(
        'Pago insuficiente o excedente no reembolsable en efectivo',
      );
    const counter = await tx.documentCounter.upsert({
      where: {
        organizationId_namespace: {
          organizationId: actor.organizationId,
          namespace: 'SALE',
        },
      },
      create: {
        organizationId: actor.organizationId,
        namespace: 'SALE',
        value: 1,
      },
      update: { value: { increment: 1 } },
    });
    const result = await tx.sale.update({
      where: { id },
      data: {
        ...sum,
        change,
        credit,
        tip,
        status: 'CONFIRMED',
        confirmedAt: new Date(),
        folio: `${settings.receiptPrefix}-${String(counter.value).padStart(8, '0')}`,
        currency: settings.currency,
        moneyPrecision: settings.moneyPrecision,
        taxRate: settings.taxRate,
        taxIncluded: settings.taxIncluded,
        storeSnapshot: {
          name: settings.name,
          branch: branch.name,
          address: branch.address,
          timeZone: branch.timeZone,
        },
      },
      include: includeSale,
    });
    // La cotización de origen queda aceptada; si otra venta ya la aceptó, esta no se cobra.
    if (sale.quoteId) {
      const accepted = await tx.quote.updateMany({
        where: {
          id: sale.quoteId,
          organizationId: actor.organizationId,
          acceptedAt: null,
        },
        data: { acceptedAt: new Date(), saleId: id },
      });
      if (!accepted.count)
        throw new ConflictException('La cotización ya fue aceptada');
    }
    if (cashTotal.minus(change).gt(0))
      await this.cash.movement(
        tx,
        actor,
        sale.cashSessionId,
        cashTotal.minus(change),
        'SALE',
        id,
        'Cobro de venta',
      );
    await this.domain.audit(tx, actor, 'sale.confirmed', id, {
      total: sum.total,
      folio: result.folio,
      ...(credit.gt(0) ? { credit } : {}),
      ...(tip.gt(0) ? { tip } : {}),
    });
    return this.documents.view(result, this.domain.costs(member));
  }
  async get(actor: Actor, id: string) {
    const { sale, member } = await this.documents.document(actor, id);
    return this.documents.view(sale, this.domain.costs(member));
  }
  async list(actor: Actor, q: PageInput) {
    q = await this.domain.days(actor, q);
    const scope = await this.domain.scope(actor, q.branchId);
    const sales = await this.domain.db.sale.findMany({
      where: {
        ...scope.where,
        createdAt: dates(q),
        ...(scope.member.role === 'CASHIER'
          ? { actorId: actor.userId }
          : q.actorId
            ? { actorId: q.actorId }
            : {}),
        ...(q.customerId ? { customerId: q.customerId } : {}),
        ...(q.q ? { folio: { contains: q.q, mode: 'insensitive' } } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      ...paging(q),
      orderBy: { createdAt: 'desc' },
      include: includeSale,
    });
    return {
      items: sales.map((s) =>
        this.documents.view(s, this.domain.costs(scope.member)),
      ),
      page: q.page,
      limit: q.limit,
    };
  }
  async receipt(actor: Actor, id: string, html: boolean) {
    const { sale } = await this.documents.document(actor, id);
    if (!sale.confirmedAt)
      throw new ConflictException('La venta no está confirmada');
    const receipt = this.documents.view(sale, false);
    if (!html) return receipt;
    const store = sale.storeSnapshot as Record<string, Prisma.JsonValue>;
    // Impuesto por tasa: una sola línea si todas coinciden; si no, el desglose.
    const byRate = new Map<string, Prisma.Decimal>();
    for (const line of sale.lines) {
      const rate = line.taxRate.toNumber().toString();
      byRate.set(
        rate,
        (byRate.get(rate) ?? new Prisma.Decimal(0)).plus(line.tax),
      );
    }
    const mode = sale.taxIncluded ? 'incluidos' : 'agregados';
    const taxHtml =
      byRate.size > 1
        ? `Impuestos (varias tasas, ${mode}): ${sale.tax.toFixed(sale.moneyPrecision)} (${[
            ...byRate,
          ]
            .sort(([a], [b]) => Number(b) - Number(a))
            .map(
              ([rate, tax]) => `${rate}%: ${tax.toFixed(sale.moneyPrecision)}`,
            )
            .join(' · ')})`
        : `Impuestos (${sale.taxRate.toString()}% ${mode}): ${sale.tax.toFixed(sale.moneyPrecision)}`;
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Recibo ${escapeHtml(sale.folio)}</title><style>body{font:14px sans-serif;max-width:700px;margin:30px auto}table{width:100%;border-collapse:collapse}td,th{padding:8px;text-align:left;border-bottom:1px solid #ddd}@media print{body{margin:0}}</style></head><body><h1>${escapeHtml(store.name)}</h1><p>${escapeHtml(store.branch)} · ${escapeHtml(store.address)}</p><h2>Recibo ${escapeHtml(sale.folio)}</h2><p>${escapeHtml(sale.confirmedAt.toISOString())} · ${escapeHtml(sale.currency)} · ${escapeHtml(sale.status)}</p><table><tr><th>Artículo</th><th>Cantidad</th><th>Precio</th><th>Total</th></tr>${sale.lines.map((l) => `<tr><td>${escapeHtml(l.sku)} ${escapeHtml(l.name)}</td><td>${l.quantity.toString()}</td><td>${l.price.toFixed(sale.moneyPrecision)}</td><td>${l.total.toFixed(sale.moneyPrecision)}</td></tr>`).join('')}</table><p>Bruto: ${sale.gross.toFixed(sale.moneyPrecision)} · Descuento: ${sale.discount.toFixed(sale.moneyPrecision)} · ${taxHtml}</p><h2>Total: ${sale.total.toFixed(sale.moneyPrecision)} ${escapeHtml(sale.currency)}</h2>${sale.payments.map((p) => `<p>${escapeHtml(p.methodName)}: ${p.amount.toFixed(sale.moneyPrecision)}</p>`).join('')}${sale.tip.gt(0) ? `<p>Propina: ${sale.tip.toFixed(sale.moneyPrecision)}</p>` : ''}<p>Cambio: ${sale.change.toFixed(sale.moneyPrecision)}</p>${sale.credit.gt(0) ? `<p>Al fiado: ${sale.credit.toFixed(sale.moneyPrecision)}</p>` : ''}<p>Recibo interno. No es un comprobante fiscal certificado.</p></body></html>`;
  }
}
