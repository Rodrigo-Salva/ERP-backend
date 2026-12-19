import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { CatalogOrdersService } from '../services/catalog-orders.service';

@ApiTags('public-catalog')
@ApiBearerAuth()
@Controller('organizations/:organizationId/catalog-orders')
export class CatalogOrdersController {
  constructor(private readonly orders: CatalogOrdersService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query('status') status?: string,
  ) {
    return this.orders.list(
      actor(req, org),
      ['PENDING', 'ACCEPTED', 'REJECTED'].includes(status ?? '')
        ? status
        : undefined,
    );
  }

  @Post(':id/accept')
  @HttpCode(200)
  accept(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.decide(actor(req, org), id, true);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.decide(actor(req, org), id, false);
  }
}
