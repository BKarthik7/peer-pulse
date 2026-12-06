import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { StructuredLogger, createLogContext, withLogContext } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { OutboxRepository } from './outbox.repository.js';
import { MediaService } from './media.service.js';

@Injectable()
export class MediaWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;

  constructor(@Inject(AppConfiguration) private readonly config: AppConfiguration, @Inject(OutboxRepository) private readonly registry: OutboxRepository, @Inject(MediaService) private readonly media: MediaService, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  onApplicationBootstrap(): void { if (this.config.outboxWorkerEnabled) this.schedule(); }

  async runOnce(): Promise<void> {
    for (const tenantId of await this.registry.tenantIds()) await this.runTenant(tenantId);
  }

  async runTenant(tenantId: string): Promise<void> {
    await withLogContext({ ...createLogContext(), tenantId }, async () => {
      try { await this.media.reconcileTenant(tenantId); }
      catch (error) { this.logger.failure(error, { operation: 'media.reconcile' }); }
    });
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.running = this.runOnce().catch(error => { this.logger.failure(error, { operation: 'media.poll' }); }).finally(() => { if (!this.stopped) this.schedule(); });
    }, 5000);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> { this.stopped = true; clearTimeout(this.timer); await this.running; }
}
