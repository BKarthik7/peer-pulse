import { Body, Controller, Get, Inject, Module, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { TENANT_ROLES } from '@peer-pulse/contracts';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { MembershipService } from './membership.service.js';
import { MembershipRepository } from './membership.repository.js';
import { oidcSubjectSchema, parseInput } from './validation.js';
import { OutboxModule } from './outbox.module.js';

const updateSchema = z.object({ role: z.enum(TENANT_ROLES).optional(), active: z.boolean().optional() }).strict().refine(value => Object.keys(value).length > 0);
const provisionSchema = z.object({ subject: oidcSubjectSchema, displayName: z.string().trim().min(1).max(200), role: z.enum(TENANT_ROLES) }).strict();
const querySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), after: z.uuid().optional() }).strict();

@Controller('api/tenants/:tenantId/members')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('members.manage')
export class MembershipController {
  constructor(@Inject(MembershipService) private readonly service: MembershipService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query() input: unknown) {
    const query = parseInput(querySchema, input);
    return this.service.list(request.authentication.principal, query.limit, query.after);
  }

  @Get('audit')
  audit(@Req() request: AuthenticatedRequest) {
    return this.service.audit(request.authentication.principal);
  }

  @Post()
  provision(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    return this.service.provision(request.authentication.principal, parseInput(provisionSchema, input));
  }

  @Patch(':userId')
  change(@Req() request: AuthenticatedRequest, @Param('userId') userId: string, @Body() input: unknown) {
    return this.service.change(request.authentication.principal, parseInput(z.uuid(), userId), parseInput(updateSchema, input));
  }
}

@Module({ imports: [AuthorizationModule, OutboxModule], controllers: [MembershipController], providers: [MembershipService, MembershipRepository], exports: [MembershipRepository] })
export class MembershipModule {}
