import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { InputDocs, InputPipe } from '../../../common/domain/input';
import {
  CouponInput,
  couponPatchSchema,
  CouponPatch,
  couponSchema,
} from '../dto/coupon.input';
import { CouponsService } from '../services/coupons.service';

@ApiTags('sales')
@ApiBearerAuth()
@Controller('organizations/:organizationId/coupons')
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.coupons.list(actor(req, org));
  }

  @Post()
  @InputDocs(couponSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(couponSchema)) body: CouponInput,
  ) {
    return this.coupons.create(actor(req, org), body);
  }

  @Patch(':id')
  @InputDocs(couponPatchSchema)
  archive(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(couponPatchSchema)) body: CouponPatch,
  ) {
    return this.coupons.archive(actor(req, org), id, body);
  }
}
