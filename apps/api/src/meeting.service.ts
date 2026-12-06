import { Inject, Injectable } from '@nestjs/common';
import type { Principal } from '@peer-pulse/contracts';
import { AuthorizationPolicy } from './authorization.js';
import { MeetingRepository, type CreateMeeting, type QueueRound } from './meeting.repository.js';
import type { MeetingAction, RoundAction } from './meeting-state.js';

@Injectable()
export class MeetingService {
  constructor(@Inject(MeetingRepository) private readonly repository: MeetingRepository, @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy) {}

  list(principal: Principal, projectId: string) {
    this.policy.require(principal, 'sessions.join');
    return this.repository.list(principal, projectId);
  }

  snapshot(principal: Principal, sessionId: string) {
    this.policy.require(principal, 'sessions.join');
    return this.repository.snapshot(principal, sessionId);
  }

  create(principal: Principal, projectId: string, input: CreateMeeting) {
    this.policy.require(principal, 'sessions.host');
    return this.repository.create(principal, projectId, input);
  }

  command(principal: Principal, sessionId: string, expectedRevision: number, action: MeetingAction) {
    this.policy.require(principal, 'sessions.host');
    return this.repository.command(principal, sessionId, expectedRevision, action);
  }

  queue(principal: Principal, sessionId: string, input: QueueRound) {
    this.policy.require(principal, 'sessions.host');
    return this.repository.queue(principal, sessionId, input);
  }

  roundCommand(principal: Principal, sessionId: string, roundId: string, expectedRevision: number, action: RoundAction) {
    this.policy.require(principal, 'sessions.host');
    return this.repository.roundCommand(principal, sessionId, roundId, expectedRevision, action);
  }
}
