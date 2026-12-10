import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { StructuredLogger } from '@peer-pulse/logging';
import { MediaControl } from './media-control.js';
import { MediaRepository } from './media.repository.js';
import { RedisService } from './redis.service.js';
import { ApiError } from './errors.js';
import type { SessionAuthentication } from './login-session.service.js';
import { uuidSchema } from './validation.js';
import { MeetingRepository } from './meeting.repository.js';
import { MediaInventoryService } from './media-inventory.service.js';
import { MediaRemovalService } from './media-removal.service.js';

@Injectable()
export class MediaService {
  constructor(@Inject(MediaRepository) private readonly repository: MediaRepository, @Inject(MediaControl) private readonly control: MediaControl, @Inject(RedisService) private readonly redis: RedisService, @Inject(MeetingRepository) private readonly meetings: MeetingRepository, @Inject(StructuredLogger) private readonly logger: StructuredLogger, @Inject(MediaInventoryService) private readonly inventory: MediaInventoryService, @Inject(MediaRemovalService) private readonly removals: MediaRemovalService) {}

  async access(authentication: SessionAuthentication, sessionId: string, connectionId: string) {
    const client = await this.redis.ready();
    const count = await client.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],10) end; return n", { keys: [`pulse:{${authentication.principal.tenantId}}:media-rate:${authentication.sessionId}`], arguments: [] }) as number;
    if (count > 20) throw new ApiError('RATE_LIMITED', 429, 'Wait briefly before requesting another media grant.');
    const session = await this.meetings.access(authentication.principal, sessionId);
    if (!['lobby', 'live'].includes(session.status)) throw new ApiError('MEDIA_UNAVAILABLE', 409, 'Media is available while this session is in the lobby or live.');
    const principal = await this.repository.bind(authentication, sessionId, connectionId);
    try { return await this.control.grant(principal.tenantId, sessionId, connectionId, principal.displayName); }
    catch (error) {
      this.logger.failure(error, { dependency: 'livekit', operation: 'media.access' });
      throw new ApiError('MEDIA_UNAVAILABLE', 503, 'The media server is temporarily unavailable. Try again.');
    }
  }

  async webhook(body: Buffer, authorization?: string): Promise<void> {
    let event;
    try { event = await this.control.webhooks.receive(body.toString('utf8'), authorization); }
    catch { throw new ApiError('WEBHOOK_INVALID', 401, 'The media webhook signature could not be verified.'); }
    const room = /^pp_([a-f0-9-]{36})_([a-f0-9-]{36})$/.exec(event.room?.name ?? '');
    if (!room) return;
    const tenant = uuidSchema.safeParse(room[1]);
    const session = uuidSchema.safeParse(room[2]);
    const createdAt = new Date(Number(event.createdAt) * 1000);
    if (!tenant.success || !session.success || !event.id || event.id.length > 128 || !event.room?.sid || event.room.sid.length > 128 || !Number.isFinite(createdAt.getTime()) || createdAt.getTime() < Date.now() - 86_400_000 || createdAt.getTime() > Date.now() + 30_000 || (event.participant && (event.participant.identity.length > 256 || event.participant.sid.length > 128))) throw new ApiError('WEBHOOK_INVALID', 400, 'The media event fields are invalid.');
    const connection = uuidSchema.safeParse(/^pc_([a-f0-9-]{36})$/.exec(event.participant?.identity ?? '')?.[1]);
    await this.repository.webhook(tenant.data, { eventId: event.id, bodyHash: createHash('sha256').update(body).digest('hex'), type: event.event, createdAt, sessionId: session.data, roomSid: event.room.sid, identity: event.participant?.identity, participantSid: event.participant?.sid, ...(connection.success ? { connectionId: connection.data } : {}) });
    await this.removals.drain(tenant.data);
  }

  async reconcileTenant(tenantId: string): Promise<void> {
    let reviewed: ReadonlySet<string> = new Set();
    try { reviewed = await this.inventory.reviewTenant(tenantId); }
    catch (error) { this.logger.failure(error, { dependency: 'livekit', operation: 'media.inventory' }); }
    await this.repository.review(tenantId, reviewed);
    await this.removals.drain(tenantId);
  }
}
