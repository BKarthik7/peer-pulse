import { Inject, Injectable } from '@nestjs/common';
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
    const rooms = (await this.control.rooms.listRooms()).filter(room => room.name.startsWith(prefix));
    for (const room of rooms) {
      const session = uuidSchema.safeParse(room.name.slice(prefix.length));
      if (!session.success) continue;
      let participants;
      try { participants = await this.control.rooms.listParticipants(room.name); }
      catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'not_found') continue;
        throw error;
      }
      // Leave pool capacity available for foreground requests while recovering a room.
      for (let offset = 0; offset < participants.length; offset += 4) {
        await Promise.all(participants.slice(offset, offset + 4).map(async participant => {
          const id = await this.repository.reviewRemoteParticipant(tenantId, session.data, participant.identity);
          if (id) reviewed.add(id);
        }));
      }
    }
    return reviewed;
  }
}
