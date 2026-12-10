import { Inject, Injectable } from '@nestjs/common';
import { ParticipantInfo_State } from 'livekit-server-sdk';
import { MediaControl } from './media-control.js';
import { MediaRepository } from './media.repository.js';
import { uuidSchema } from './validation.js';

/** Discover live connections independently of webhook delivery or cached presence. */
@Injectable()
export class MediaInventoryService {
  constructor(@Inject(MediaControl) private readonly control: MediaControl, @Inject(MediaRepository) private readonly repository: MediaRepository) {}

  async reviewTenant(tenantId: string): Promise<ReadonlySet<string>> {
    const reviewed = new Set<string>();
    const prefix = `pp_${tenantId}_`;
    const initiallyConnected = await this.repository.presenceSnapshot(tenantId);
    const rooms = (await this.control.rooms.listRooms()).filter(room => room.name.startsWith(prefix));
    for (const room of rooms) {
      const session = uuidSchema.safeParse(room.name.slice(prefix.length));
      if (!session.success) continue;
      const before = await this.repository.presenceSnapshot(tenantId, session.data);
      let participants;
      try { participants = await this.control.rooms.listParticipants(room.name); }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'not_found') continue;
        throw error;
      }
      // Room names can be reused after deletion; never apply an old generation.
      const confirmed = (await this.control.rooms.listRooms([room.name])).find(candidate => candidate.sid === room.sid);
      if (!confirmed) continue;
      const bindings = new Map(before.map(connection => [`pc_${connection.id}`, connection]));
      // Leave pool capacity available for foreground requests while recovering a room.
      for (let offset = 0; offset < participants.length; offset += 4) {
        await Promise.all(participants.slice(offset, offset + 4).map(async participant => {
          const binding = bindings.get(participant.identity);
          const presence = binding && participant.state === ParticipantInfo_State.ACTIVE ? { before: binding, roomSid: room.sid, participantSid: participant.sid, joinedAt: new Date(Number(participant.joinedAt) * 1000) } : undefined;
          const id = await this.repository.reviewRemoteParticipant(tenantId, session.data, participant.identity, presence);
          if (id) reviewed.add(id);
        }));
      }
      const identities = new Set(participants.map(participant => participant.identity));
      for (const connection of before) {
        if (connection.connected && connection.roomSid === room.sid && !identities.has(`pc_${connection.id}`)) await this.repository.clearAbsentPresence(connection);
      }
    }
    const roomSids = new Set(rooms.map(room => room.sid));
    for (const connection of initiallyConnected) {
      if (connection.roomSid && !roomSids.has(connection.roomSid)) await this.repository.clearAbsentPresence(connection);
    }
    return reviewed;
  }
}
