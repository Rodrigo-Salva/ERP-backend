import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { InputDocs, InputPipe } from '../../../common/domain/input';
import { RequestWithId } from '../../../common/http/request-context.middleware';
import {
  changePasswordSchema,
  twoFactorCodeSchema,
  twoFactorDisableSchema,
  TwoFactorCodeInput,
  TwoFactorDisableInput,
  loginSchema,
  registerSchema,
  ChangePasswordInput,
  LoginInput,
  RegisterInput,
} from '../dto/auth.input';
import { ProfileResponseDto, SessionResponseDto } from '../dto/auth.response';
import { AuthService } from '../services/auth.service';
import { TwoFactorService } from '../services/two-factor.service';
import {
  AuthenticatedRequest,
  Public,
} from '../../../common/auth/authenticated-request';

@ApiTags('auth')
@Controller('auth')
@UseGuards(ThrottlerGuard)
@Throttle({ default: { limit: 10, ttl: 60000 } })
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary:
      'Crea propietario, organización, sucursal y almacén en una transacción',
  })
  @ApiCreatedResponse({ type: SessionResponseDto })
  @InputDocs(registerSchema)
  register(
    @Body(new InputPipe(registerSchema)) body: RegisterInput,
    @Req() request: RequestWithId,
  ) {
    return this.auth.register(body, request.requestId);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOkResponse({ type: SessionResponseDto })
  @InputDocs(loginSchema)
  login(
    @Body(new InputPipe(loginSchema)) body: LoginInput,
    @Req() request: RequestWithId,
  ) {
    return this.auth.login(body, request.requestId);
  }

  @Post('refresh')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Rota el token y conserva el vencimiento original de la sesión',
  })
  @ApiOkResponse({ type: SessionResponseDto })
  refresh(@Req() request: AuthenticatedRequest) {
    return this.auth.refresh(request.auth);
  }

  @Post('logout')
  @HttpCode(204)
  @ApiBearerAuth()
  logout(@Req() request: AuthenticatedRequest) {
    return this.auth.logout(request.auth, request.requestId);
  }
}

@ApiTags('auth')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private readonly auth: AuthService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  @Get('two-factor')
  twoFactorStatus(@Req() request: AuthenticatedRequest) {
    return this.twoFactor.status(request.auth.userId);
  }

  @Post('two-factor/setup')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  twoFactorSetup(@Req() request: AuthenticatedRequest) {
    return this.twoFactor.setup(request.auth.userId);
  }

  @Post('two-factor/enable')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @InputDocs(twoFactorCodeSchema)
  twoFactorEnable(
    @Body(new InputPipe(twoFactorCodeSchema)) body: TwoFactorCodeInput,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.twoFactor.enable(request.auth.userId, body.code);
  }

  @Post('two-factor/disable')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @InputDocs(twoFactorDisableSchema)
  twoFactorDisable(
    @Body(new InputPipe(twoFactorDisableSchema)) body: TwoFactorDisableInput,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.twoFactor.disable(
      request.auth.userId,
      body.password,
      body.code,
    );
  }

  @Get()
  @ApiOperation({ summary: 'Usuario actual y membresías vigentes' })
  @ApiOkResponse({ type: ProfileResponseDto })
  profile(@Req() request: AuthenticatedRequest) {
    return this.auth.profile(request.auth.userId);
  }

  @Post('password')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiOperation({
    summary: 'Cambia la contraseña propia y cierra las demás sesiones',
  })
  @InputDocs(changePasswordSchema)
  password(
    @Body(new InputPipe(changePasswordSchema)) body: ChangePasswordInput,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.auth.changePassword(request.auth, body, request.requestId);
  }
}
