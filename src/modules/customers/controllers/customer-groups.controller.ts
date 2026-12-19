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
  CustomerGroupInput,
  customerGroupPatch,
  CustomerGroupPatch,
  customerGroupSchema,
} from '../dto/customers.input';
import { CustomerGroupsService } from '../services/customer-groups.service';

@ApiTags('customers')
@ApiBearerAuth()
@Controller('organizations/:organizationId/customer-groups')
export class CustomerGroupsController {
  constructor(private readonly groups: CustomerGroupsService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.groups.list(actor(req, org));
  }
  @Post()
  @InputDocs(customerGroupSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(customerGroupSchema)) body: CustomerGroupInput,
  ) {
    return this.groups.save(actor(req, org), body);
  }
  @Patch(':id')
  @InputDocs(customerGroupPatch)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(customerGroupPatch)) body: CustomerGroupPatch,
  ) {
    return this.groups.save(actor(req, org), body, id);
  }
}
