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
import { z } from 'zod';
import { AuthenticatedRequest } from '../../common/auth/authenticated-request';
import { requestActor as actor } from '../../common/domain/domain.service';
import { InputDocs, InputPipe } from '../../common/domain/input';
import { ApprovalsService } from './approvals.service';

const pinSchema = z.object({ pin: z.string().regex(/^\d{4,8}$/) }).strict();
type PinInput = z.infer<typeof pinSchema>;

@ApiTags('approvals')
@ApiBearerAuth()
@Controller('organizations/:organizationId/approval-pin')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  status(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.approvals.status(actor(req, org));
  }
  @Post()
  @InputDocs(pinSchema)
  set(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(pinSchema)) body: PinInput,
  ) {
    return this.approvals.set(actor(req, org), body.pin);
  }
  @Post('clear')
  clear(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.approvals.set(actor(req, org), null);
  }
}
