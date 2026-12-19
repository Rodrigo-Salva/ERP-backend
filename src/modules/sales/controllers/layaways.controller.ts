import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import {
  InputDocs,
  InputPipe,
  PageInput,
  pageSchema,
} from '../../../common/domain/input';
import {
  LayawayCancelInput,
  layawayCancelSchema,
  LayawayDepositInput,
  layawayDepositSchema,
  LayawayInput,
  layawaySchema,
} from '../dto/layaway.input';
import { LayawaysService } from '../services/layaways.service';

@ApiTags('sales')
@ApiBearerAuth()
@Controller('organizations/:organizationId/layaways')
export class LayawaysController {
  constructor(private readonly layaways: LayawaysService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.layaways.list(actor(req, org), q);
  }

  @Post()
  @InputDocs(layawaySchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(layawaySchema)) body: LayawayInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.layaways.create(actor(req, org), body, key);
  }

  @Post(':id/deposits')
  @InputDocs(layawayDepositSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  deposit(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(layawayDepositSchema)) body: LayawayDepositInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.layaways.deposit(actor(req, org), id, body, key);
  }

  @Post(':id/dispatch')
  dispatch(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.layaways.dispatch(actor(req, org), id);
  }

  @Post(':id/cancel')
  @InputDocs(layawayCancelSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  cancel(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(layawayCancelSchema)) body: LayawayCancelInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.layaways.cancel(actor(req, org), id, body, key);
  }
}
