import { ApiError } from './errors.js';
import type { MeetingRecord, RoundRecord } from './meeting.schema.js';

export type MeetingAction = 'open_lobby' | 'start_live' | 'close';
export type RoundAction = 'start' | 'open_evaluation' | 'complete';

/** Pure transition rules. The repository supplies a locked snapshot and database time. */
export class MeetingState {
  constructor(readonly session: MeetingRecord, readonly rounds: readonly RoundRecord[]) {}

  requireRevision(expectedRevision: number): void {
    if (expectedRevision !== this.session.revision) throw new ApiError('REVISION_CONFLICT', 409, 'The session changed. Refresh its snapshot before retrying.');
  }

  meeting(action: MeetingAction): MeetingRecord['status'] {
    if (action === 'open_lobby' && this.session.status === 'draft') return 'lobby';
    if (action === 'start_live' && this.session.status === 'lobby') return 'live';
    if (action === 'close' && this.session.status !== 'closed') return 'closed';
    throw new ApiError('INVALID_TRANSITION', 409, 'This session action is not available in its current state.');
  }

  requireQueueable(): void {
    if (this.session.status === 'closed') throw new ApiError('SESSION_CLOSED', 409, 'This session is closed.');
  }

  due(now: Date): Array<{ roundId: string; patch: Partial<RoundRecord>; event: string }> {
    if (this.session.status !== 'live') return [];
    const changes: Array<{ roundId: string; patch: Partial<RoundRecord>; event: string }> = [];
    for (const original of this.rounds) {
      let round = original;
      if (round.status === 'presenting' && round.presentationDeadline! <= now) {
        const start = round.presentationDeadline!;
        const patch = { status: 'evaluating' as const, evaluationStartedAt: start, evaluationDeadline: new Date(start.getTime() + round.evaluationSeconds * 1000) };
        changes.push({ roundId: round.id, patch, event: 'round.evaluation_opened' });
        round = { ...round, ...patch };
      }
      if (round.status === 'evaluating' && round.evaluationDeadline! <= now) {
        changes.push({ roundId: round.id, patch: { status: 'completed', completedAt: round.evaluationDeadline }, event: 'round.completed' });
      }
    }
    return changes;
  }

  round(roundId: string, action: RoundAction): RoundRecord {
    if (this.session.status !== 'live') throw new ApiError('SESSION_NOT_LIVE', 409, 'Start the session before changing a presentation.');
    const round = this.rounds.find(item => item.id === roundId);
    if (!round) throw new ApiError('ROUND_NOT_FOUND', 404, 'The presentation round was not found.');
    if (action === 'start' && round.status === 'queued') {
      if (this.rounds.some(item => ['presenting', 'evaluating'].includes(item.status))) throw new ApiError('ROUND_ACTIVE', 409, 'Complete the active presentation before starting another.');
      if (this.rounds.find(item => item.status === 'queued')?.id !== round.id) throw new ApiError('ROUND_ORDER', 409, 'Start the next queued presentation first.');
      return round;
    }
    if (action === 'open_evaluation' && round.status === 'presenting') return round;
    if (action === 'complete' && round.status === 'evaluating') return round;
    throw new ApiError('INVALID_TRANSITION', 409, 'This presentation action is not available in its current state.');
  }
}
