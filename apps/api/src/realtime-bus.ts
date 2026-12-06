import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { createClient } from 'redis';
import { z } from 'zod';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { uuidSchema } from './validation.js';

const envelope = z.object({ id: uuidSchema, tenantId: uuidSchema, aggregateId: uuidSchema, revision: z.number().int().min(0), type: z.string().regex(/^(session|round|auth)\.[a-z_]+$/), traceId: z.string().regex(/^[a-f0-9]{32}$/).nullable(), createdAt: z.iso.datetime() }).strict();
export type RealtimeEvent = z.infer<typeof envelope>;

@Injectable()
export class RealtimeBus extends EventEmitter implements OnModuleDestroy {
  readonly subscriber;
  private connection?: Promise<void>;
  private lastError = 0;
  private subscribed = false;
  private initialized = false;

  constructor(@Inject(AppConfiguration) config: AppConfiguration, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {
    super();
    this.subscriber = createClient({ url: config.redisUrl, pingInterval: 5000, disableOfflineQueue: true, socket: { connectTimeout: 2000, socketTimeout: 15_000, reconnectStrategy: retries => Math.min(5000, 250 * 2 ** Math.min(retries, 5)) } });
    this.subscriber.on('error', error => {
      this.subscribed = false;
      if (Date.now() - this.lastError > 5000) { this.logger.failure(error, { dependency: 'redis-subscriber' }); this.lastError = Date.now(); }
      this.emit('unavailable');
    });
    this.subscriber.on('reconnecting', () => { this.subscribed = false; this.emit('unavailable'); });
    this.subscriber.on('ready', () => { if (this.initialized) this.subscribed = true; });
  }

  async start(): Promise<void> {
    this.connection ??= this.subscriber.connect().then(async () => {
      await this.subscriber.pSubscribe('pulse:{*}:fanout', (message, channel) => {
        try {
          const parsed = envelope.safeParse(JSON.parse(message));
          if (!parsed.success || channel !== `pulse:{${parsed.data.tenantId}}:fanout`) return;
          this.emit('event', parsed.data);
        } catch { this.logger.warn('realtime.invalid_event'); }
      });
      this.initialized = true;
      this.subscribed = true;
    });
    await this.connection;
  }

  get ready(): boolean { return this.subscriber.isReady && this.subscribed; }

  onModuleDestroy() {
    this.removeAllListeners();
    if (this.subscriber.isOpen) this.subscriber.destroy();
  }
}
