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
import { WhatsappNotifierService } from '../../whatsapp/services/whatsapp-notifier.service';
import {
  AppointmentInput,
  appointmentQuery,
  AppointmentQuery,
  appointmentSchema,
  AvailabilityQuery,
  availabilityQuery,
  CancelInput,
  cancelSchema,
  ChargeInput,
  chargeSchema,
  ProfessionalInput,
  professionalPatch,
  ProfessionalPatch,
  professionalSchema,
  RemindInput,
  remindSchema,
  RescheduleInput,
  rescheduleSchema,
  ServiceInput,
  servicePatch,
  ServicePatch,
  serviceSchema,
} from '../dto/appointments.input';
import { AppointmentsService } from '../services/appointments.service';
import { AppointmentsCatalogService } from '../services/catalog.service';

@ApiTags('appointments')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class AppointmentsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly catalog: AppointmentsCatalogService,
    private readonly whatsapp: WhatsappNotifierService,
  ) {}

  @Get('services')
  services(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.catalog.services(actor(req, org), q);
  }

  @Post('services')
  @InputDocs(serviceSchema)
  createService(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(serviceSchema)) body: ServiceInput,
  ) {
    return this.catalog.saveService(actor(req, org), body);
  }

  @Patch('services/:id')
  @InputDocs(servicePatch)
  updateService(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(servicePatch)) body: ServicePatch,
  ) {
    return this.catalog.saveService(actor(req, org), body, id);
  }

  @Get('professionals')
  professionals(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(pageSchema)) q: PageInput,
  ) {
    return this.catalog.professionals(actor(req, org), q);
  }

  @Post('professionals')
  @InputDocs(professionalSchema)
  createProfessional(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(professionalSchema)) body: ProfessionalInput,
  ) {
    return this.catalog.saveProfessional(actor(req, org), body);
  }

  @Patch('professionals/:id')
  @InputDocs(professionalPatch)
  updateProfessional(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(professionalPatch)) body: ProfessionalPatch,
  ) {
    return this.catalog.saveProfessional(actor(req, org), body, id);
  }

  @Get('appointments')
  list(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(appointmentQuery)) q: AppointmentQuery,
  ) {
    return this.appointments.list(actor(req, org), q);
  }

  @Get('appointments/availability')
  availability(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Query(new InputPipe(availabilityQuery)) q: AvailabilityQuery,
  ) {
    return this.appointments.availability(actor(req, org), q);
  }

  @Post('appointments')
  @InputDocs(appointmentSchema)
  create(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(appointmentSchema)) body: AppointmentInput,
  ) {
    return this.appointments.create(actor(req, org), body);
  }

  @Post('appointments/reminders')
  @InputDocs(remindSchema)
  remind(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body(new InputPipe(remindSchema)) body: RemindInput,
  ) {
    return this.whatsapp.remindAppointments(actor(req, org), body.day);
  }

  @Post('appointments/:id/confirm')
  confirm(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.appointments.confirm(actor(req, org), id);
  }

  @Post('appointments/:id/complete')
  complete(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.appointments.complete(actor(req, org), id);
  }

  @Post('appointments/:id/charge')
  @InputDocs(chargeSchema)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  charge(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(chargeSchema)) body: ChargeInput,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.appointments.charge(actor(req, org), id, body, key);
  }

  @Post('appointments/:id/no-show')
  noShow(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.appointments.noShow(actor(req, org), id);
  }

  @Post('appointments/:id/cancel')
  @InputDocs(cancelSchema)
  cancel(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(cancelSchema)) body: CancelInput,
  ) {
    return this.appointments.cancel(actor(req, org), id, body);
  }

  @Post('appointments/:id/reschedule')
  @InputDocs(rescheduleSchema)
  reschedule(
    @Req() req: AuthenticatedRequest,
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new InputPipe(rescheduleSchema)) body: RescheduleInput,
  ) {
    return this.appointments.reschedule(actor(req, org), id, body);
  }
}
