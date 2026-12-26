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
import {
  GiftCardInput,
  giftCardCode,
  giftCardSchema,
} from '../dto/gift-card.input';
import { GiftCardsService } from '../services/gift-cards.service';

@ApiTags('sales')
@ApiBearerAuth()
@Controller('organizations/:organizationId/gift-cards')
export class GiftCardsController {
  constructor(private readonly cards: GiftCardsService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.cards.list(actor(req, org));
  }

  @Get('by-code/:code')
  lookup(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('code', new InputPipe(giftCardCode)) code: string,
  ) {
    return this.cards.lookup(actor(req, org), code);
  }

  @Post()
  @InputDocs(giftCardSchema)
  issue(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(giftCardSchema)) body: GiftCardInput,
  ) {
    return this.cards.issue(actor(req, org), body);
  }
}
