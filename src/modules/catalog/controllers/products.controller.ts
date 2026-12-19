import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { InputDocs, InputPipe } from '../../../common/domain/input';
import { context } from './catalog-context';
import { requestActor } from '../../../common/domain/domain.service';
import {
  bulkPriceSchema,
  importSchema,
  BulkPriceInput,
  ImportInput,
} from '../dto/import.input';
import { BulkPriceService } from '../services/bulk-price.service';
import { ImportService } from '../services/import.service';
import { InternalBarcodesService } from '../services/internal-barcodes.service';
import { ProductsService } from '../services/products.service';
import {
  createProductSchema,
  productsQuerySchema,
  updateProductSchema,
  CreateProductInput,
  ProductsQuery,
  UpdateProductInput,
} from '../dto/catalog.input';
import { ProductResponseDto, ProductsPageDto } from '../dto/catalog.response';

@ApiTags('products')
@ApiBearerAuth()
@Controller('organizations/:organizationId/products')
export class ProductsController {
  constructor(
    private readonly catalog: ProductsService,
    private readonly imports: ImportService,
    private readonly prices: BulkPriceService,
    private readonly barcodes: InternalBarcodesService,
  ) {}

  @Post('bulk-price')
  @InputDocs(bulkPriceSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  bulkPrice(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body(new InputPipe(bulkPriceSchema)) body: BulkPriceInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.prices.change(requestActor(req, organizationId), body, key);
  }

  @Post('barcodes')
  generateBarcodes(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ) {
    return this.barcodes.generate(requestActor(req, organizationId));
  }

  @Post('import')
  @InputDocs(importSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  importProducts(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body(new InputPipe(importSchema)) body: ImportInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.imports.import(requestActor(req, organizationId), body, key);
  }

  @Get()
  @ApiOkResponse({ type: ProductsPageDto })
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Query(new InputPipe(productsQuerySchema)) query: ProductsQuery,
  ) {
    return this.catalog.products(req.auth.userId, organizationId, query);
  }

  @Get(':id')
  @ApiOkResponse({ type: ProductResponseDto })
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.detail(req.auth.userId, organizationId, id);
  }

  @Post()
  @ApiCreatedResponse({ type: ProductResponseDto })
  @InputDocs(createProductSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body(new InputPipe(createProductSchema)) body: CreateProductInput,
  ) {
    return this.catalog.createProduct(context(req, organizationId), body);
  }

  @Patch(':id')
  @ApiOkResponse({ type: ProductResponseDto })
  @InputDocs(updateProductSchema)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(updateProductSchema)) body: UpdateProductInput,
  ) {
    return this.catalog.updateProduct(context(req, organizationId), id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @ApiOkResponse({ type: ProductResponseDto })
  archive(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.archiveProduct(context(req, organizationId), id, true);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @ApiOkResponse({ type: ProductResponseDto })
  restore(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.catalog.archiveProduct(context(req, organizationId), id, false);
  }
}
