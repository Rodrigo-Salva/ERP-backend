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
import { ComboInput, comboSchema } from '../dto/combo.input';
import { CombosService } from '../services/combos.service';

@ApiTags('sales')
@ApiBearerAuth()
@Controller('organizations/:organizationId/combos')
export class CombosController {
  constructor(private readonly combos: CombosService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.combos.list(actor(req, org));
  }

  @Post()
  @InputDocs(comboSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(comboSchema)) body: ComboInput,
  ) {
    return this.combos.create(actor(req, org), body);
  }

  @Post(':id/archive')
  archive(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.combos.archive(actor(req, org), id);
  }
}
