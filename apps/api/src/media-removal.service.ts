import { Inject, Injectable } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { StructuredLogger } from '@peer-pulse/logging';
import { MediaControl, mediaRoomName } from './media-control.js';
import { MediaRepository } from './media.repository.js';

/** Durable retries live in PostgreSQL; this singleton only bounds work within a pod. */
@Injectable()
export class MediaRemovalService {
  private readonly running = new Map<string, Promise<void>>();

  constructor(@Inject(MediaRepository) private readonly repository: MediaRepository, @Inject(MediaControl) private readonly control: MediaControl, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  drain(tenantId: string): Promise<void> {
    const running = this.running.get(tenantId);
    if (running) return running;
    const pending = this.process(tenantId).finally(() => this.running.delete(tenantId));
    this.running.set(tenantId, pending);
    return pending;
  }

  private async process(tenantId: string): Promise<void> {
    const deadline = performance.now() + 3_000;
    let cursor: { sessionId: string; identity: string } | undefined;
    let attempted = 0;
    while (attempted < 500 && performance.now() < deadline) {
      const removals = await this.repository.removals(tenantId, cursor);
      if (!removals.length) return;
      for (let offset = 0; offset < removals.length; offset += 4) {
        if (attempted >= 500 || performance.now() >= deadline) return;
        const batch = removals.slice(offset, offset + 4);
        await Promise.all(batch.map(removal => this.remove(tenantId, removal)));
        attempted += batch.length;
        // Advance even after failure: one broken entry cannot starve later entries.
        cursor = batch[batch.length - 1]!;
      }
    }
  }

  private async remove(tenantId: string, removal: { sessionId: string; identity: string }): Promise<void> {
    try {
      try { await this.control.rooms.removeParticipant(mediaRoomName(tenantId, removal.sessionId), removal.identity); }
      catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'not_found')) throw error; }
      await this.repository.removed(tenantId, removal.sessionId, removal.identity);
    } catch (error) { this.logger.failure(error, { dependency: 'livekit', tenantId, operation: 'media.remove' }); }
  }
}
