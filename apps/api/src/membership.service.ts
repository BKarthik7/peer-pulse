import { Inject, Injectable } from '@nestjs/common';
import type { Principal, TenantRole } from '@peer-pulse/contracts';
import { AuthorizationPolicy } from './authorization.js';
import { MembershipRepository, type MembershipChange, type MembershipPatch } from './membership.repository.js';
import { ApiError } from './errors.js';

@Injectable()
export class MembershipService {
  constructor(
    @Inject(MembershipRepository) private readonly repository: MembershipRepository,
    @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy,
  ) {}

  list(principal: Principal, limit: number, after?: string) {
    this.policy.require(principal, 'members.manage');
    return this.repository.list(principal.tenantId, limit, after);
  }

  change(principal: Principal, userId: string, patch: MembershipPatch) {
    this.policy.require(principal, 'members.manage');
    return this.repository.change(principal.tenantId, principal.userId, userId, patch, change => {
      this.requireCurrentStaff(principal, change.actorRole);
      if (!change.target) throw new ApiError('MEMBER_NOT_FOUND', 404, 'The institution member was not found.');
      if (change.actorRole === 'lab_instructor' && (![change.target.role, patch.role ?? change.target.role].every(role => ['teacher', 'peer'].includes(role)))) {
        throw new ApiError('FORBIDDEN', 403, 'Lab instructors can manage teacher and peer memberships.');
      }
      this.preserveAdministrator(change, patch);
    });
  }

  provision(principal: Principal, input: { subject: string; displayName: string; role: TenantRole }) {
    this.policy.require(principal, 'members.manage');
    return this.repository.provision(principal.tenantId, principal.userId, input, role => {
      this.requireCurrentStaff(principal, role);
      if (role === 'lab_instructor' && !['teacher', 'peer'].includes(input.role)) throw new ApiError('FORBIDDEN', 403, 'Lab instructors can assign teacher and peer roles.');
    });
  }

  audit(principal: Principal) {
    this.policy.require(principal, 'members.manage');
    return this.repository.audit(principal.tenantId);
  }

  private requireCurrentStaff(principal: Principal, role?: TenantRole): void {
    if (!role) throw new ApiError('AUTH_REQUIRED', 401, 'An active institution membership is required.');
    this.policy.require({ ...principal, role }, 'members.manage');
  }

  private preserveAdministrator(change: MembershipChange, patch: MembershipPatch): void {
    const target = change.target!;
    const removesAdministrator = target.role === 'admin' && target.active && ((patch.role ?? target.role) !== 'admin' || !(patch.active ?? target.active));
    if (removesAdministrator && change.activeAdminCount <= 1) throw new ApiError('LAST_ADMIN', 409, 'The institution must retain an active administrator.');
  }
}
