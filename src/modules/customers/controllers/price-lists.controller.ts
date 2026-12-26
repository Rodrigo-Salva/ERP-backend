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
  PriceListInput,
  priceListItemsSchema,
  PriceListItemsInput,
  priceListPatch,
  PriceListPatch,
  priceListSchema,
} from '../dto/customers.input';
import { PriceListsService } from '../services/price-lists.service';

@ApiTags('customers')
@ApiBearerAuth()
@Controller('organizations/:organizationId/price-lists')
export class PriceListsController {
  constructor(private readonly lists: PriceListsService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.lists.list(actor(req, org));
  }
  @Post()
  @InputDocs(priceListSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(priceListSchema)) body: PriceListInput,
  ) {
    return this.lists.save(actor(req, org), body);
  }
  @Patch(':id')
  @InputDocs(priceListPatch)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(priceListPatch)) body: PriceListPatch,
  ) {
    return this.lists.save(actor(req, org), body, id);
  }
  @Get(':id/items')
  items(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.lists.items(actor(req, org), id);
  }
  @Patch(':id/items')
  @InputDocs(priceListItemsSchema)
  setItems(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(priceListItemsSchema)) body: PriceListItemsInput,
  ) {
    return this.lists.setItems(actor(req, org), id, body);
  }
}
