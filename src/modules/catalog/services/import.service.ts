import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Actor, DomainService } from '../../../common/domain/domain.service';
import { Prisma } from '../../../generated/prisma/client';
import { InventoryService } from '../../inventory/services/inventory.service';
import { ImportInput } from '../dto/import.input';

/**
 * Alta masiva de productos con su stock inicial. Es todo o nada: primero se revisan todas
 * las filas y se informa de cada problema; solo si no hay ninguno se escribe.
 */
@Injectable()
export class ImportService {
  constructor(
    private readonly domain: DomainService,
    private readonly inventory: InventoryService,
  ) {}

  import(actor: Actor, body: ImportInput, key?: string) {
    return this.domain.run(
      actor,
      'manage',
      'product.import',
      body,
      async (tx, member) => {
        const { organizationId } = actor;
        const withStock = body.rows.some((r) => /[1-9]/.test(r.initialStock));
        if (withStock) {
          if (!this.domain.allowed(member, 'inventory.adjust'))
            throw new ForbiddenException(
              'No tienes permiso para cargar stock inicial',
            );
          if (!body.warehouseId)
            throw new BadRequestException('Elige el almacén del stock inicial');
          await this.domain.warehouse(tx, actor, body.warehouseId);
        }

        const units = new Map(
          (await tx.unitOfMeasure.findMany({ where: { organizationId } })).map(
            (u) => [u.code, u],
          ),
        );
        const categories = new Map(
          (await tx.category.findMany({ where: { organizationId } })).map(
            (c) => [c.nameKey, c],
          ),
        );
        const taken = await tx.productVariant.findMany({
          where: {
            organizationId,
            OR: [
              { sku: { in: body.rows.map((r) => r.sku) } },
              {
                barcode: {
                  in: body.rows.flatMap((r) => (r.barcode ? [r.barcode] : [])),
                },
              },
            ],
          },
          select: { sku: true, barcode: true },
        });
        const skus = new Set(taken.map((v) => v.sku));
        const barcodes = new Set(taken.map((v) => v.barcode));

        const problems: string[] = [];
        body.rows.forEach((row, index) => {
          // La fila 1 del archivo es la cabecera.
          const report = (text: string) =>
            problems.push(`Fila ${index + 2}: ${text}`);
          if (skus.has(row.sku)) report(`el SKU ${row.sku} está repetido`);
          skus.add(row.sku);
          if (row.barcode) {
            if (barcodes.has(row.barcode))
              report(`el código de barras ${row.barcode} está repetido`);
            barcodes.add(row.barcode);
          }
          const unit = units.get(row.unit);
          if (unit?.archivedAt) report(`la unidad ${row.unit} está archivada`);
          const precision = unit?.precision ?? 0;
          for (const value of [row.initialStock, row.lowStockThreshold])
            if (new Prisma.Decimal(value).decimalPlaces() > precision)
              report(`${value} no admite esos decimales en ${row.unit}`);
          if (
            row.category &&
            categories.get(row.category.toLowerCase())?.archivedAt
          )
            report(`la categoría ${row.category} está archivada`);
        });
        if (problems.length)
          throw new BadRequestException(problems.slice(0, 20));

        const importId = randomUUID();
        for (const row of body.rows) {
          let unit = units.get(row.unit);
          if (!unit) {
            unit = await tx.unitOfMeasure.create({
              data: {
                organizationId,
                code: row.unit,
                name: row.unit === 'UND' ? 'Unidad' : row.unit,
              },
            });
            units.set(row.unit, unit);
          }
          let categoryId: string | undefined;
          if (row.category) {
            const nameKey = row.category.toLowerCase();
            let category = categories.get(nameKey);
            if (!category) {
              category = await tx.category.create({
                data: { organizationId, name: row.category, nameKey },
              });
              categories.set(nameKey, category);
            }
            categoryId = category.id;
          }
          const product = await tx.product.create({
            data: {
              organizationId,
              name: row.name,
              unitId: unit.id,
              categoryId,
              lowStockThreshold: row.lowStockThreshold,
              taxRate: row.taxRate,
            },
          });
          const variant = await tx.productVariant.create({
            data: {
              organizationId,
              productId: product.id,
              sku: row.sku,
              barcode: row.barcode,
              cost: row.cost,
              price: row.price,
            },
          });
          if (/[1-9]/.test(row.initialStock))
            await this.inventory.move(
              tx,
              actor,
              member,
              body.warehouseId!,
              variant.id,
              new Prisma.Decimal(row.initialStock),
              'ADJUSTMENT',
              importId,
              'Stock inicial importado',
              new Prisma.Decimal(row.cost),
            );
        }
        const result = { created: body.rows.length };
        await this.domain.audit(
          tx,
          actor,
          'product.imported',
          importId,
          result,
        );
        return result;
      },
      { idempotent: true, key, timeout: 60000 },
    );
  }
}
