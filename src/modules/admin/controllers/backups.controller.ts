import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { BackupsService } from '../services/backups.service';

@ApiTags('backups')
@ApiBearerAuth()
@Controller('organizations/:organizationId/backups')
export class BackupsController {
  constructor(private readonly service: BackupsService) {}
  @Get()
  status(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.service.status(actor(req, org));
  }
  @Post()
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.service.create(actor(req, org));
  }
  @Get('file/:name')
  async file(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('name') name: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { stream, size } = await this.service.file(actor(req, org), name);
    response.set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    });
    return new StreamableFile(stream);
  }
}
