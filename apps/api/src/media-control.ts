import { Inject, Injectable } from '@nestjs/common';
import { AccessToken, RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk';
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
}
