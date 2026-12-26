import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { InputDocs, InputPipe } from '../../../common/domain/input';
import { PromotionInput, promotionSchema } from '../dto/promotion.input';
import { PromotionsService } from '../services/promotions.service';

@ApiTags('sales')
@ApiBearerAuth()
@Controller('organizations/:organizationId/promotions')
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.promotions.list(actor(req, org));
  }

  @Post()
  @InputDocs(promotionSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(promotionSchema)) body: PromotionInput,
  ) {
    return this.promotions.create(actor(req, org), body);
  }

  @Post(':id/archive')
  archive(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.promotions.archive(actor(req, org), id);
  }
}
