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
import {
  InputDocs,
  InputPipe,
  PageInput,
  pageSchema,
} from '../../../common/domain/input';
import { requestActor as actor } from '../../../common/domain/domain.service';
import { AuthenticatedRequest } from '../../../common/auth/authenticated-request';
import { CustomersService } from '../services/customers.service';
import { CustomerPrivacyService } from '../services/customer-privacy.service';
import { PaymentPlansService } from '../services/payment-plans.service';
import { PlanInput, planSchema } from '../dto/payment-plan.input';
import {
  customerPatch,
  customerPaymentSchema,
  customerImportSchema,
  customerSchema,
  CustomerPaymentInput,
  anonymizeSchema,
  mergeCustomerSchema,
  AnonymizeInput,
  MergeCustomerInput,
  voidPaymentSchema,
  VoidPaymentInput,
  CustomerImportInput,
  CustomerInput,
  CustomerPatch,
} from '../dto/customers.input';

@ApiTags('customers')
@ApiBearerAuth()
@Controller('organizations/:organizationId/customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly plans: PaymentPlansService,
    private readonly privacy: CustomerPrivacyService,
  ) {}
  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.customers.list(actor(req, org), q);
  }
  @Post()
  @InputDocs(customerSchema)
  save(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(customerSchema)) body: CustomerInput,
  ) {
    return this.customers.save(actor(req, org), body);
  }
  @Post('import')
  @InputDocs(customerImportSchema)
  importCustomers(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(customerImportSchema)) body: CustomerImportInput,
  ) {
    return this.customers.import(actor(req, org), body);
  }
  @Get('receivables')
  receivables(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
  ) {
    return this.customers.receivables(actor(req, org));
  }
  @Get(':id/profile')
  profile(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.customers.profile(actor(req, org), id);
  }

  /** Entrega todos los datos que se guardan de la persona (derecho de acceso). */
  @Get(':id/data-export')
  dataExport(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.privacy.export(actor(req, org), id);
  }

  /** Borra los datos de identidad del cliente y conserva su historial sin nombre. */
  @Post(':id/anonymize')
  @InputDocs(anonymizeSchema)
  anonymize(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(anonymizeSchema)) body: AnonymizeInput,
  ) {
    return this.privacy.anonymize(actor(req, org), id, body.reason);
  }

  /** Une este cliente duplicado con otro: todo su historial pasa al que se queda. */
  @Post(':id/merge')
  @InputDocs(mergeCustomerSchema)
  merge(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(mergeCustomerSchema)) body: MergeCustomerInput,
  ) {
    return this.privacy.merge(actor(req, org), id, body.intoId);
  }

  @Get(':id/payment-plan')
  paymentPlan(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.plans.current(actor(req, org), id);
  }

  @Post(':id/payment-plan')
  @InputDocs(planSchema)
  createPaymentPlan(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(planSchema)) body: PlanInput,
  ) {
    return this.plans.create(actor(req, org), id, body);
  }

  @Get(':id/account')
  account(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.customers.account(actor(req, org), id);
  }
  @Post(':id/payments')
  @InputDocs(customerPaymentSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  pay(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(customerPaymentSchema)) body: CustomerPaymentInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.customers.pay(actor(req, org), id, body, key);
  }
  @Post(':id/payments/:paymentId/void')
  @InputDocs(voidPaymentSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  voidPayment(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body(new InputPipe(voidPaymentSchema)) body: VoidPaymentInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.customers.voidPayment(
      actor(req, org),
      id,
      paymentId,
      body,
      key,
    );
  }
  @Patch(':id')
  @InputDocs(customerPatch)
  update(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(customerPatch)) body: CustomerPatch,
  ) {
    return this.customers.save(actor(req, org), body, id);
  }
}
