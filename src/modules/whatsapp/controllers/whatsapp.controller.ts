import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { WhatsappNotifierService } from '../services/whatsapp-notifier.service';

@ApiTags('whatsapp')
@ApiBearerAuth()
@Controller('organizations/:organizationId/whatsapp')
export class WhatsappController {
  constructor(private readonly notifier: WhatsappNotifierService) {}

  @Get('status')
  status(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.status(actor(req, org));
  }

  @Post('link')
  @HttpCode(200)
  link(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.link(actor(req, org));
  }

  @Post('unlink')
  @HttpCode(200)
  unlink(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.unlink(actor(req, org));
  }

  @Get('notifications')
  notifications(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.history(actor(req, org));
  }

  @Post('installment-reminders')
  @HttpCode(200)
  remindInstallments(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.remindInstallments(actor(req, org));
  }

  @Post('birthdays')
  @HttpCode(200)
  greetBirthdays(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.greetBirthdays(actor(req, org));
  }

  @Post('debt-reminders')
  @HttpCode(200)
  remindDebts(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.notifier.remindDebts(actor(req, org));
  }
}
