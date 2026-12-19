import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  ParseUUIDPipe,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../../common/auth/authenticated-request';
import { InputDocs, InputPipe } from '../../../common/domain/input';
import {
  PublicOrderInput,
  publicOrderSchema,
} from '../dto/catalog-orders.input';
import { CatalogOrdersService } from '../services/catalog-orders.service';
import { PublicCatalogService } from '../services/public-catalog.service';

@ApiTags('public-catalog')
@Public()
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 120, ttl: 60000 } })
@Controller('public/catalog/:slug')
export class PublicCatalogController {
  constructor(
    private readonly catalog: PublicCatalogService,
    private readonly orders: CatalogOrdersService,
  ) {}

  @Get()
  show(@Param('slug') slug: string) {
    return this.catalog.show(slug);
  }

  /** Pedido de un visitante: límite estricto de peticiones porque no exige sesión. */
  @Post('orders')
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  @InputDocs(publicOrderSchema)
  order(
    @Param('slug') slug: string,
    @Body(new InputPipe(publicOrderSchema)) body: PublicOrderInput,
  ) {
    return this.orders.create(slug, body);
  }

  @Get('image/:productId')
  async image(
    @Param('slug') slug: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const image = await this.catalog.image(slug, productId);
    response.type(image.contentType);
    response.setHeader('Cache-Control', 'public, max-age=3600');
    return new StreamableFile(image.data);
  }
}
