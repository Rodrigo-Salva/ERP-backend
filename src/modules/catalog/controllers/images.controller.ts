import {
  Body,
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
import { Response } from 'express';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { InputDocs, InputPipe } from '../../../common/domain/input';
import { ImageInput, imageSchema } from '../dto/image.input';
import { ProductImagesService } from '../services/product-images.service';

@ApiTags('products')
@ApiBearerAuth()
@Controller('organizations/:organizationId/products/:id/image')
export class ImagesController {
  constructor(private readonly images: ProductImagesService) {}

  @Get()
  async show(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const image = await this.images.get(actor(req, org), id);
    response.type(image.contentType);
    // La URL lleva la versión de la foto: es seguro que el navegador la guarde.
    response.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    return new StreamableFile(image.data);
  }

  @Post()
  @InputDocs(imageSchema)
  save(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(imageSchema)) body: ImageInput,
  ) {
    return this.images.save(actor(req, org), id, body);
  }

  @Post('remove')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.images.remove(actor(req, org), id);
  }
}
