import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { StructuredLogger, createLogContext, withLogContext } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { OutboxRepository } from './outbox.repository.js';
import { MediaCapabilitiesService } from './media-capabilities.service.js';

@Injectable()
export class MediaCapabilitiesWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;
  constructor(@Inject(AppConfiguration) private readonly config: AppConfiguration, @Inject(OutboxRepository) private readonly registry: OutboxRepository, @Inject(MediaCapabilitiesService) private readonly capabilities: MediaCapabilitiesService, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}
  onApplicationBootstrap() { if (this.config.outboxWorkerEnabled) this.schedule(); }
  async runOnce() {
    for (const tenantId of await this.registry.tenantIds()) await this.runTenant(tenantId);
  }
  async runTenant(tenantId: string) {
    await withLogContext({ ...createLogContext(), tenantId }, async () => {
      try { await this.capabilities.reconcileTenant(tenantId); }
      catch (error) { this.logger.failure(error, { operation: 'media.capabilities.reconcile' }); }
    });
  }
  private schedule() {
    this.timer = setTimeout(() => {
      this.running = this.runOnce().catch(error => { this.logger.failure(error, { operation: 'media.capabilities.poll' }); }).finally(() => { if (!this.stopped) this.schedule(); });
    }, 5000);
    this.timer.unref();
  }
  async onModuleDestroy() { this.stopped = true; clearTimeout(this.timer); await this.running; }
}
