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
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import {
  InputDocs,
  InputPipe,
  PageInput,
  pageSchema,
} from '../../../common/domain/input';
import {
  AssignInput,
  assignSchema,
  CourierInput,
  courierPatch,
  CourierPatch,
  courierSchema,
  DeliveryQuery,
  deliveryQuery,
  FailInput,
  failSchema,
} from '../dto/deliveries.input';
import { CouriersService } from '../services/couriers.service';
import { DeliveriesService } from '../services/deliveries.service';

@ApiTags('deliveries')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class DeliveriesController {
  constructor(
    private readonly deliveries: DeliveriesService,
    private readonly couriers: CouriersService,
  ) {}

  @Get('deliveries')
  board(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(deliveryQuery)) q: DeliveryQuery,
  ) {
    return this.deliveries.board(actor(req, org), q);
  }

  @Get('deliveries/:id/events')
  timeline(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.deliveries.timeline(actor(req, org), id);
  }

  @Post('deliveries/:id/assign')
  @InputDocs(assignSchema)
  assign(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(assignSchema)) body: AssignInput,
  ) {
    return this.deliveries.assign(actor(req, org), id, body);
  }

  @Post('deliveries/:id/fail')
  @InputDocs(failSchema)
  fail(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(failSchema)) body: FailInput,
  ) {
    return this.deliveries.fail(actor(req, org), id, body);
  }

  @Get('couriers')
  listCouriers(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.couriers.list(actor(req, org), q);
  }

  @Post('couriers')
  @InputDocs(courierSchema)
  createCourier(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(courierSchema)) body: CourierInput,
  ) {
    return this.couriers.save(actor(req, org), body);
  }

  @Patch('couriers/:id')
  @InputDocs(courierPatch)
  updateCourier(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(courierPatch)) body: CourierPatch,
  ) {
    return this.couriers.save(actor(req, org), body, id);
  }
}
