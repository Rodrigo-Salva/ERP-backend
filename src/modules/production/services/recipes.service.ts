import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { PageInput, paging } from '../../../common/domain/input';
import { Prisma } from '../../../generated/prisma/client';
import { RecipeInput, RecipePatch } from '../dto/production.input';

/** Recetas: los insumos de una tanda de un producto terminado. */
@Injectable()
export class RecipesService {
  constructor(private readonly domain: DomainService) {}

  async list(actor: Actor, query: PageInput) {
    await this.domain.authorize(this.domain.db, actor, 'manage');
    const recipes = await this.domain.db.recipe.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(query.status === 'archived'
          ? { archivedAt: { not: null } }
          : { archivedAt: null }),
        ...(query.q
          ? {
              output: {
                product: { name: { contains: query.q, mode: 'insensitive' } },
              },
            }
          : {}),
      },
      include: { ingredients: true },
      orderBy: { createdAt: 'desc' },
      ...paging(query),
    });
    const variantIds = recipes.flatMap((r) => [
      r.outputVariantId,
      ...r.ingredients.map((i) => i.variantId),
    ]);
    const labels = await this.domain.variantLabels(
      this.domain.db,
      actor.organizationId,
      variantIds,
    );
    const variants = new Map(
      (
        await this.domain.db.productVariant.findMany({
          where: {
            organizationId: actor.organizationId,
            id: { in: [...new Set(variantIds)] },
          },
          select: { id: true, cost: true, price: true },
        })
      ).map((v) => [v.id, v]),
    );
    return {
      items: recipes.map((r) => {
        const lines = r.ingredients.map((i) => {
          const cost = variants.get(i.variantId)?.cost ?? new Prisma.Decimal(0);
          return {
            variantId: i.variantId,
            sku: labels.get(i.variantId)?.sku ?? '',
            name: labels.get(i.variantId)?.name ?? '',
            quantity: i.quantity,
            unitCost: cost,
          };
        });
        // Con el costo de catálogo de cada insumo; el costo real sale al producir.
        const batchCost = lines.reduce(
          (sum, l) => sum.plus(l.quantity.mul(l.unitCost)),
          new Prisma.Decimal(0),
        );
        const estimatedUnitCost = batchCost
          .div(r.yield)
          .toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
        const price = variants.get(r.outputVariantId)?.price ?? null;
        return {
          id: r.id,
          outputVariantId: r.outputVariantId,
          outputSku: labels.get(r.outputVariantId)?.sku ?? '',
          outputName: labels.get(r.outputVariantId)?.name ?? '',
          price,
          yield: r.yield,
          note: r.note,
          archivedAt: r.archivedAt,
          ingredients: lines,
          estimatedUnitCost,
          estimatedMargin: price ? price.minus(estimatedUnitCost) : null,
        };
      }),
      page: query.page,
      limit: query.limit,
    };
  }

  /** Comprueba que cada insumo exista y que su cantidad respete la precisión de su unidad. */
  private async check(
    tx: Prisma.TransactionClient,
    actor: Actor,
    ingredients: Array<{ variantId: string; quantity: string }>,
  ) {
    for (const line of ingredients) {
      const variant = await this.domain.variant(
        tx,
        actor.organizationId,
        line.variantId,
      );
      this.domain.quantity(line.quantity, variant.product.unit.precision);
    }
  }

  save(actor: Actor, body: RecipeInput | RecipePatch, id?: string) {
    return this.domain.run(actor, 'manage', 'recipe.save', body, async (tx) => {
      const patch = body as RecipePatch;
      const found = id
        ? await tx.recipe.findFirst({
            where: { id, organizationId: actor.organizationId },
          })
        : null;
      if (id && !found) throw new NotFoundException('Receta no encontrada');

      const outputVariantId =
        found?.outputVariantId ?? (body as RecipeInput).outputVariantId;
      const output = await this.domain.variant(
        tx,
        actor.organizationId,
        outputVariantId,
        // Una receta archivada del producto se puede seguir editando aunque el producto cambie.
        !found,
      );
      if (body.yield !== undefined)
        this.domain.quantity(body.yield, output.product.unit.precision);
      if (body.ingredients) {
        if (body.ingredients.some((i) => i.variantId === outputVariantId))
          throw new BadRequestException(
            'El producto terminado no puede ser su propio insumo',
          );
        await this.check(tx, actor, body.ingredients);
      }

      if (!id) {
        const input = body as RecipeInput;
        if (
          await tx.recipe.findFirst({
            where: { organizationId: actor.organizationId, outputVariantId },
          })
        )
          throw new ConflictException(
            'Ese producto ya tiene una receta: edítala o restáurala',
          );
        const recipe = await tx.recipe.create({
          data: {
            organizationId: actor.organizationId,
            outputVariantId,
            yield: new Prisma.Decimal(input.yield),
            note: input.note ?? null,
          },
        });
        await tx.recipeIngredient.createMany({
          data: input.ingredients.map((i) => ({
            organizationId: actor.organizationId,
            recipeId: recipe.id,
            variantId: i.variantId,
            quantity: new Prisma.Decimal(i.quantity),
          })),
        });
        await this.domain.audit(tx, actor, 'recipe.created', recipe.id);
        return recipe;
      }

      if (patch.ingredients) {
        await tx.recipeIngredient.deleteMany({
          where: { organizationId: actor.organizationId, recipeId: id },
        });
        await tx.recipeIngredient.createMany({
          data: patch.ingredients.map((i) => ({
            organizationId: actor.organizationId,
            recipeId: id,
            variantId: i.variantId,
            quantity: new Prisma.Decimal(i.quantity),
          })),
        });
      }
      const recipe = await tx.recipe.update({
        where: { id },
        data: {
          ...(patch.yield !== undefined
            ? { yield: new Prisma.Decimal(patch.yield) }
            : {}),
          ...(patch.note !== undefined ? { note: patch.note } : {}),
          ...(patch.archived !== undefined
            ? { archivedAt: patch.archived ? new Date() : null }
            : {}),
        },
      });
      await this.domain.audit(tx, actor, 'recipe.updated', id);
      return recipe;
    });
  }
}
