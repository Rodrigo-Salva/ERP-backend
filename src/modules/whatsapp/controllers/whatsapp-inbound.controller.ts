import {
  Body,
  Controller,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { Public } from '../../../common/auth/authenticated-request';
import { InputPipe } from '../../../common/domain/input';
import type { Environment } from '../../../config/environment';
import { InboundInput, inboundSchema } from '../dto/inbound.input';
import { WhatsappInboundService } from '../services/whatsapp-inbound.service';

/** Lo llama el servicio de WhatsApp (no un navegador) con la clave compartida. */
@ApiTags('whatsapp')
@Public()
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 60, ttl: 60000 } })
@Controller('whatsapp')
export class WhatsappInboundController {
  constructor(
    private readonly inbound: WhatsappInboundService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  @Post('inbound')
  @HttpCode(200)
  handle(
    @Headers('x-api-key') key: string | undefined,
    @Body(new InputPipe(inboundSchema)) body: InboundInput,
  ) {
    const expected = this.config.get('WHATSAPP_API_KEY', { infer: true });
    if (!expected) throw new NotFoundException();
    const given = Buffer.from(key ?? '');
    const wanted = Buffer.from(expected);
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
      throw new UnauthorizedException('Clave no válida');
    return this.inbound.handle(body.phone, body.text);
  }
}
