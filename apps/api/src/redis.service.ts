import { Global, Inject, Injectable, Module, type BeforeApplicationShutdown } from '@nestjs/common';
import { createClient } from 'redis';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';

@Injectable()
export class RedisService implements BeforeApplicationShutdown {
  readonly client;
  private connecting?: Promise<void>;

  constructor(@Inject(AppConfiguration) config: AppConfiguration, @Inject(StructuredLogger) logger: StructuredLogger) {
    this.client = createClient({ url: config.redisUrl, pingInterval: 2000, disableOfflineQueue: true, commandsQueueMaxLength: 1000, socket: { connectTimeout: 2000, socketTimeout: 5000, reconnectStrategy: false } });
    this.client.on('error', error => logger.failure(error, { dependency: 'redis' }));
  }

  async ready() {
    if (this.connecting) await this.connecting;
    if (!this.client.isOpen) {
      this.connecting ??= this.client.connect().then(() => {}).finally(() => { this.connecting = undefined; });
      await this.connecting;
    }
    if (!this.client.isReady) throw new Error('Redis is not ready');
    return this.client;
  }

  beforeApplicationShutdown() {
    if (this.client.isOpen) this.client.destroy();
  }
}

@Global()
@Module({ providers: [RedisService], exports: [RedisService] })
export class RedisModule {}
