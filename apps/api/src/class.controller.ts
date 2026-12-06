import { Body, Controller, Delete, Get, Inject, Module, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthorizationModule, TenantAuthGuard, PermissionGuard, RequirePermission, type AuthenticatedRequest } from './authorization.js';
import { ClassRepository } from './class.repository.js';
import { ClassService } from './class.service.js';
import { parseInput } from './validation.js';

const createSchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(120), term: z.string().trim().min(1).max(80) }).strict();

@Controller('api/tenants/:tenantId/classes')
@UseGuards(TenantAuthGuard, PermissionGuard)
@RequirePermission('classes.manage')
export class ClassController {
  constructor(@Inject(ClassService) private readonly service: ClassService) {}

  @Get()
  @RequirePermission('sessions.join')
  list(@Req() request: AuthenticatedRequest) {
    return this.service.list(request.authentication.principal);
  }

  @Get(':classId')
  @RequirePermission('sessions.join')
  get(@Req() request: AuthenticatedRequest, @Param('classId') id: string) {
    return this.service.get(request.authentication.principal, parseInput(z.uuid(), id));
  }

  @Post()
  create(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    return this.service.create(request.authentication.principal, parseInput(createSchema, input));
  }

  @Post(':classId/teachers')
  @RequirePermission('members.manage')
  assign(@Req() request: AuthenticatedRequest, @Param('classId') id: string, @Body() input: unknown) {
    const body = parseInput(z.object({ userId: z.uuid() }).strict(), input);
    return this.service.assign(request.authentication.principal, parseInput(z.uuid(), id), body.userId);
  }

  @Get(':classId/teachers')
  @RequirePermission('members.manage')
  teachers(@Req() request: AuthenticatedRequest, @Param('classId') id: string) {
    return this.service.teachers(request.authentication.principal, parseInput(z.uuid(), id));
  }

  @Delete(':classId/teachers/:userId')
  @RequirePermission('members.manage')
  unassign(@Req() request: AuthenticatedRequest, @Param('classId') id: string, @Param('userId') userId: string) {
    return this.service.unassign(request.authentication.principal, parseInput(z.uuid(), id), parseInput(z.uuid(), userId));
  }
}

@Module({ imports: [AuthorizationModule], controllers: [ClassController], providers: [ClassRepository, ClassService], exports: [ClassRepository] })
export class AcademicModule {}
