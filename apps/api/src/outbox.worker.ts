import { Inject, Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { StructuredLogger, createLogContext, withLogContext } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { MeetingModule } from './meeting.controller.js';
import { MeetingRepository } from './meeting.repository.js';
import { OutboxModule } from './outbox.module.js';
import { OutboxRepository } from './outbox.repository.js';
import { EventPublisher } from './event-publisher.js';

@Injectable()
export class OutboxWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;

  constructor(@Inject(AppConfiguration) private readonly config: AppConfiguration, @Inject(OutboxRepository) private readonly repository: OutboxRepository, @Inject(EventPublisher) private readonly publisher: EventPublisher, @Inject(MeetingRepository) private readonly meetings: MeetingRepository, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  onApplicationBootstrap(): void {
    if (this.config.outboxWorkerEnabled) this.schedule();
  }

  async runOnce(): Promise<void> {
    for (const tenantId of await this.repository.tenantIds()) await this.runTenant(tenantId);
  }

  async runTenant(tenantId: string): Promise<void> {
    await withLogContext({ ...createLogContext(), tenantId }, async () => {
      await this.meetings.advanceDue(tenantId);
      const events = await this.repository.claim(tenantId);
      const results = await Promise.allSettled(events.map(event => withLogContext({ ...createLogContext(), tenantId, ...(event.traceId ? { traceId: event.traceId } : {}) }, async () => {
        try {
          await this.publisher.publish(event);
          await this.repository.acknowledge(event);
        } catch (error) {
          const reference = this.logger.failure(error, { eventId: event.id, attempt: event.attempts, operation: 'outbox.deliver' });
          await this.repository.retry(event, reference.fingerprint);
        }
      })));
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Outbox delivery persistence failed');
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.running = this.runOnce().catch(error => { this.logger.failure(error, { operation: 'outbox.poll' }); }).finally(() => {
        this.running = undefined;
        if (!this.stopped) this.schedule();
      });
    }, 250);
    this.timer.unref();
  }
}

@Module({ imports: [OutboxModule, MeetingModule], providers: [OutboxWorker], exports: [OutboxWorker] })
export class WorkerModule {}
