import { Inject, Injectable } from '@nestjs/common';
import { AccessToken, RoomServiceClient, WebhookReceiver, TrackSource } from 'livekit-server-sdk';
import { AppConfiguration } from './configuration.js';

export function mediaRoomName(tenantId: string, sessionId: string): string { return `pp_${tenantId}_${sessionId}`; }
export function mediaIdentity(connectionId: string): string { return `pc_${connectionId}`; }
export interface PublisherProfile { connectionId: string; camera: boolean; screen: boolean }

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

  async synchronize(tenantId: string, sessionId: string, profiles: readonly PublisherProfile[]): Promise<void> {
    const room = mediaRoomName(tenantId, sessionId);
    let participants;
    try {
      participants = await this.rooms.listParticipants(room);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'not_found') return;
      throw error;
    }
    const desired = new Map(profiles.map(profile => [mediaIdentity(profile.connectionId), [
      ...(profile.camera ? [TrackSource.CAMERA, TrackSource.MICROPHONE] : []),
      ...(profile.screen ? [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO] : []),
    ]]));
    const clean = { canPublish: false, canPublishData: false, canSubscribe: true, canUpdateMetadata: false, canPublishSources: [] };
    const revoke = participants.filter(participant => {
      const sources = desired.get(participant.identity) ?? [];
      const permission = participant.permission;
      return permission?.canPublishData || permission?.canUpdateMetadata || (permission?.canPublish && (!sources.length || !permission.canPublishSources.length || permission.canPublishSources.some(source => !sources.includes(source))));
    });
    const revocations = await Promise.allSettled(revoke.map(participant => this.rooms.updateParticipant(room, participant.identity, { permission: clean })));
    this.checkResults(revocations);
    // Do not grant a new publisher or source until all excess permissions have been removed.
    const grants = await Promise.allSettled(participants.map(async participant => {
      const sources = desired.get(participant.identity);
      if (!sources?.length) return;
      const current = participant.permission;
      if (!revoke.includes(participant) && current?.canPublish && current.canSubscribe && !current.canPublishData && current.canPublishSources.length === sources.length && sources.every(source => current.canPublishSources.includes(source))) return;
      await this.rooms.updateParticipant(room, participant.identity, { permission: { ...clean, canPublish: true, canPublishSources: sources } });
    }));
    this.checkResults(grants);
  }

  private checkResults(results: PromiseSettledResult<unknown>[]) {
    const failures = results.filter(result => result.status === 'rejected' && !(result.reason instanceof Error && 'code' in result.reason && result.reason.code === 'not_found'));
    if (failures.length) throw new AggregateError(failures.map(result => result.status === 'rejected' ? result.reason : undefined), 'Media permission synchronization failed');
  }
}
