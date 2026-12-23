import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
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
  ProduceInput,
  produceSchema,
  RecipeInput,
  recipePatch,
  RecipePatch,
  recipeSchema,
} from '../dto/production.input';
import { ProductionService } from '../services/production.service';
import { RecipesService } from '../services/recipes.service';

@ApiTags('production')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class ProductionController {
  constructor(
    private readonly recipes: RecipesService,
    private readonly production: ProductionService,
  ) {}

  @Get('recipes')
  listRecipes(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.recipes.list(actor(req, org), q);
  }

  @Post('recipes')
  @InputDocs(recipeSchema)
  createRecipe(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(recipeSchema)) body: RecipeInput,
  ) {
    return this.recipes.save(actor(req, org), body);
  }

  @Patch('recipes/:id')
  @InputDocs(recipePatch)
  updateRecipe(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(recipePatch)) body: RecipePatch,
  ) {
    return this.recipes.save(actor(req, org), body, id);
  }

  @Get('production-runs')
  listRuns(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.production.list(actor(req, org), q);
  }

  @Post('production-runs')
  @InputDocs(produceSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  produce(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(produceSchema)) body: ProduceInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.production.produce(actor(req, org), body, key);
  }
}
