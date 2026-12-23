import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { dates, json, PageInput, paging } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import { InventoryService } from '../../inventory/services/inventory.service';
import { ProduceInput } from '../dto/production.input';

interface Consumed {
  variantId: string;
  sku: string;
  name: string;
  quantity: string;
  cost: string;
}

/** Producción: gasta insumos del almacén y suma el producto terminado al costo real. */
@Injectable()
export class ProductionService {
  constructor(
    private readonly domain: DomainService,
    private readonly inventory: InventoryService,
  ) {}

  produce(actor: Actor, body: ProduceInput, key?: string) {
    return this.domain.run(
      actor,
      'manage',
      'production.run',
      body,
      async (tx, member) => {
        const recipe = await tx.recipe.findFirst({
          where: { id: body.recipeId, organizationId: actor.organizationId },
          include: { ingredients: true },
        });
        if (!recipe) throw new NotFoundException('Receta no encontrada');
        if (recipe.archivedAt)
          throw new ConflictException('La receta está archivada');
        const warehouse = await this.domain.warehouse(
          tx,
          actor,
          body.warehouseId,
        );
        // Las llamadas con sucursal restringida se autorizan sobre la del almacén.
        await this.domain.authorize(tx, actor, 'manage', warehouse.branchId);

        const batches = new Prisma.Decimal(body.batches);
        const made = recipe.yield.mul(batches).toDecimalPlaces(3);
        const runId = randomUUID();
        const labels = await this.domain.variantLabels(
          tx,
          actor.organizationId,
          [
            recipe.outputVariantId,
            ...recipe.ingredients.map((i) => i.variantId),
          ],
        );
        const outputLabel = labels.get(recipe.outputVariantId);
        await this.fitsUnit(
          tx,
          actor,
          recipe.outputVariantId,
          made,
          outputLabel?.name,
        );

        let totalCost = new Prisma.Decimal(0);
        const consumed: Consumed[] = [];
        for (const ingredient of recipe.ingredients) {
          const need = ingredient.quantity
            .mul(batches)
            .toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP);
          const label = labels.get(ingredient.variantId);
          if (need.lte(0))
            throw new ConflictException(
              `La cantidad de ${label?.name ?? 'un insumo'} es demasiado pequeña`,
            );
          await this.fitsUnit(
            tx,
            actor,
            ingredient.variantId,
            need,
            label?.name,
          );
          try {
            const movement = await this.inventory.move(
              tx,
              actor,
              member,
              warehouse.id,
              ingredient.variantId,
              need.negated(),
              'PRODUCTION_OUT',
              runId,
              `Producción de ${outputLabel?.name ?? 'producto'}`,
            );
            const cost = movement.valueDelta.negated();
            totalCost = totalCost.plus(cost);
            consumed.push({
              variantId: ingredient.variantId,
              sku: label?.sku ?? '',
              name: label?.name ?? '',
              quantity: need.toString(),
              cost: cost.toDecimalPlaces(4).toString(),
            });
          } catch (error) {
            if (!(error instanceof ConflictException)) throw error;
            const balance = await tx.inventoryBalance.findUnique({
              where: {
                organizationId_warehouseId_variantId: {
                  organizationId: actor.organizationId,
                  warehouseId: warehouse.id,
                  variantId: ingredient.variantId,
                },
              },
            });
            throw new ConflictException(
              `Falta ${label?.name ?? 'un insumo'}: hay ${(balance?.quantity ?? 0).toString()} y se necesitan ${need.toString()}`,
            );
          }
        }

        const unitCost = totalCost.div(made);
        await this.inventory.move(
          tx,
          actor,
          member,
          warehouse.id,
          recipe.outputVariantId,
          made,
          'PRODUCTION_IN',
          runId,
          `Producción de ${outputLabel?.name ?? 'producto'}`,
          unitCost,
        );
        const run = await tx.productionRun.create({
          data: {
            id: runId,
            organizationId: actor.organizationId,
            branchId: warehouse.branchId,
            warehouseId: warehouse.id,
            recipeId: recipe.id,
            outputVariantId: recipe.outputVariantId,
            actorId: actor.userId,
            batches,
            quantity: made,
            totalCost: totalCost.toDecimalPlaces(4),
            unitCost: unitCost.toDecimalPlaces(4),
            consumed: json<Prisma.InputJsonValue>(consumed),
            note: body.note ?? null,
          },
        });
        await this.domain.audit(tx, actor, 'production.ran', runId, {
          quantity: made,
          totalCost,
        });
        return {
          ...run,
          outputSku: outputLabel?.sku ?? '',
          outputName: outputLabel?.name ?? '',
        };
      },
      { idempotent: true, key },
    );
  }

  /** Avisa con claridad si la cantidad calculada no cabe en los decimales de la unidad. */
  private async fitsUnit(
    tx: Prisma.TransactionClient,
    actor: Actor,
    variantId: string,
    quantity: Prisma.Decimal,
    name = 'el producto',
  ) {
    const variant = await this.domain.variant(
      tx,
      actor.organizationId,
      variantId,
      false,
    );
    if (quantity.decimalPlaces() > variant.product.unit.precision)
      throw new BadRequestException(
        `${name}: ${quantity.toString()} no es una cantidad válida para su unidad; prueba con otra cantidad de tandas`,
      );
  }

  async list(actor: Actor, query: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    query = await this.domain.days(actor, query);
    const scope = await this.domain.scope(actor, query.branchId);
    const runs = await this.domain.db.productionRun.findMany({
      where: { ...scope.where, createdAt: dates(query) },
      include: { actor: { select: { name: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      ...paging(query),
    });
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      runs.map((r) => r.outputVariantId),
    );
    const warehouses = await this.domain.warehouseNames(
      this.domain.db,
      actor.organizationId,
      runs.map((r) => r.warehouseId),
    );
    return {
      items: runs.map(({ actor: by, ...run }) => ({
        ...run,
        outputSku: labels.get(run.outputVariantId)?.sku ?? '',
        outputName: labels.get(run.outputVariantId)?.name ?? '',
        warehouseName: warehouses.get(run.warehouseId) ?? '',
        actorName: by.name,
      })),
      page: query.page,
      limit: query.limit,
    };
  }
}
