import { Body, Controller, Get, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { AcademicModule } from './class.controller.js';
import { MembershipModule } from './membership.controller.js';
import { RosterRepository } from './roster.repository.js';
import { RosterService } from './roster.service.js';
import { parseInput } from './validation.js';

const previewSchema = z.object({ csv: z.string().min(1).max(600_000) }).strict();
const saveSchema = previewSchema.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/) });

@Controller('api/tenants/:tenantId/classes/:classId/roster')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('classes.manage')
export class RosterController {
  constructor(@Inject(RosterService) private readonly service: RosterService) {}

  @Get()
  @RequirePermission('sessions.join')
  list(@Req() request: AuthenticatedRequest, @Param('classId') id: string) {
    return this.service.list(request.authentication.principal, parseInput(z.uuid(), id));
  }

  @Post('preview')
  preview(@Req() request: AuthenticatedRequest, @Param('classId') id: string, @Body() input: unknown) {
    return this.service.preview(request.authentication.principal, parseInput(z.uuid(), id), parseInput(previewSchema, input).csv);
  }

  @Post('import')
  save(@Req() request: AuthenticatedRequest, @Param('classId') id: string, @Body() input: unknown) {
    const body = parseInput(saveSchema, input);
    return this.service.save(request.authentication.principal, parseInput(z.uuid(), id), body.csv, body.digest);
  }
}

@Module({ imports: [AuthorizationModule, AcademicModule, MembershipModule], controllers: [RosterController], providers: [RosterRepository, RosterService] })
export class RosterModule {}
