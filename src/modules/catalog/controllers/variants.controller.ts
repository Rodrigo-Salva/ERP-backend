import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  InputDocs,
  InputPipe,
  PageInput,
  pageSchema,
} from '../../../common/domain/input';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { PriceHistoryService } from '../services/price-history.service';
import { VariantsService } from '../services/variants.service';
import {
  variantPatch,
  variantSchema,
  presentationPatch,
  presentationSchema,
  PresentationInput,
  PresentationPatch,
  VariantInput,
  VariantPatch,
} from '../dto/variants.input';

@ApiTags('variants')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class VariantsController {
  constructor(
    private readonly service: VariantsService,
    private readonly history: PriceHistoryService,
  ) {}
  @Get('variants/:variantId/price-history')
  priceHistory(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
  ) {
    return this.history.history(actor(req, org), variantId);
  }
  @Get('variants')
  variants(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.service.variants(actor(req, org), q);
  }
  @Get('products/:id/variants')
  productVariants(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.service.variants(actor(req, org), q, id);
  }
  @Post('products/:id/variants')
  @InputDocs(variantSchema)
  variant(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(variantSchema)) body: VariantInput,
  ) {
    return this.service.variant(actor(req, org), id, body);
  }
  @Post('products/:id/variants/:variantId/presentations')
  @InputDocs(presentationSchema)
  presentation(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body(new InputPipe(presentationSchema)) body: PresentationInput,
  ) {
    return this.service.presentation(actor(req, org), id, variantId, body);
  }
  @Patch('products/:id/variants/:variantId/presentations/:presentationId')
  @InputDocs(presentationPatch)
  presentationUpdate(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Param('presentationId', ParseUUIDPipe) presentationId: string,
    @Body(new InputPipe(presentationPatch)) body: PresentationPatch,
  ) {
    return this.service.presentation(
      actor(req, org),
      id,
      variantId,
      body,
      presentationId,
    );
  }
  @Patch('products/:id/variants/:variantId')
  @InputDocs(variantPatch)
  variantPatch(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body(new InputPipe(variantPatch)) body: VariantPatch,
  ) {
    return this.service.variant(actor(req, org), id, body, variantId);
  }
}
