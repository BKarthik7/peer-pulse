import { Inject, Injectable } from '@nestjs/common';
import type { Principal } from '@peer-pulse/contracts';
import { AuthorizationPolicy } from './authorization.js';
import { ClassRepository, type CreateClass } from './class.repository.js';

@Injectable()
export class ClassService {
  constructor(@Inject(ClassRepository) private readonly repository: ClassRepository, @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy) {}

  list(principal: Principal) {
    this.policy.require(principal, 'sessions.join');
    return this.repository.list(principal);
  }

  get(principal: Principal, classId: string) {
    this.policy.require(principal, 'sessions.join');
    return this.repository.get(principal, classId);
  }

  create(principal: Principal, input: CreateClass) {
    this.policy.require(principal, 'classes.manage');
    return this.repository.create(principal, input);
  }

  assign(principal: Principal, classId: string, teacherId: string) {
    this.policy.require(principal, 'members.manage');
    return this.repository.assign(principal, classId, teacherId);
  }

  teachers(principal: Principal, classId: string) {
    this.policy.require(principal, 'members.manage');
    return this.repository.teachers(principal, classId);
  }

  unassign(principal: Principal, classId: string, teacherId: string) {
    this.policy.require(principal, 'members.manage');
    return this.repository.unassign(principal, classId, teacherId);
  }
}
