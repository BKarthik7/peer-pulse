import { Inject, Injectable } from '@nestjs/common';
import { AccessToken, RoomServiceClient, WebhookReceiver, TrackSource } from 'livekit-server-sdk';
import { AppConfiguration } from './configuration.js';

export function mediaRoomName(tenantId: string, sessionId: string): string { return `pp_${tenantId}_${sessionId}`; }
export function mediaIdentity(connectionId: string): string { return `pc_${connectionId}`; }

@Injectable()
export class MediaControl {
  readonly rooms: RoomServiceClient;
  readonly webhooks: WebhookReceiver;

  constructor(@Inject(AppConfiguration) private readonly config: AppConfiguration) {
    this.rooms = new RoomServiceClient(config.livekitUrl, config.livekitApiKey, config.livekitApiSecret, { requestTimeout: 3, failover: false });
    this.webhooks = new WebhookReceiver(config.livekitApiKey, config.livekitApiSecret);
  }

  async grant(tenantId: string, sessionId: string, connectionId: string, displayName: string) {
    const roomName = mediaRoomName(tenantId, sessionId);
    await this.rooms.createRoom({ name: roomName, maxParticipants: 500, emptyTimeout: 120, departureTimeout: 30 });
    const identity = mediaIdentity(connectionId);
    const access = new AccessToken(this.config.livekitApiKey, this.config.livekitApiSecret, { identity, name: displayName, ttl: 60 });
    access.addGrant({ roomJoin: true, room: roomName, canSubscribe: true, canPublish: false, canPublishData: false, canPublishSources: [], canUpdateOwnMetadata: false });
    return { connectionId, roomName, participantIdentity: identity, token: await access.toJwt(), serverUrl: this.config.livekitPublicUrl, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  }

  async screen(tenantId: string, sessionId: string, connectionId: string, enabled: boolean): Promise<void> {
    const room = mediaRoomName(tenantId, sessionId);
    const identity = mediaIdentity(connectionId);
    if (enabled) {
      // Clear any permission left behind by an interrupted earlier operation before granting a new publisher.
      for (const participant of await this.rooms.listParticipants(room)) {
        if (participant.identity !== identity && participant.permission?.canPublish) {
          await this.rooms.updateParticipant(room, participant.identity, { permission: { canPublish: false, canPublishData: false, canSubscribe: true, canPublishSources: [] } });
        }
      }
    }
    try {
      await this.rooms.updateParticipant(room, identity, { permission: { canPublish: enabled, canPublishData: false, canSubscribe: true, canUpdateMetadata: false, canPublishSources: enabled ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : [] } });
    } catch (error) {
      if (!enabled && error instanceof Error && 'code' in error && error.code === 'not_found') return;
      throw error;
    }
  }
}
