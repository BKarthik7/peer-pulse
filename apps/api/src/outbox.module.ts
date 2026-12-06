import { Module } from '@nestjs/common';
import { RedisModule } from './redis.service.js';
import { EventPublisher, RedisEventPublisher } from './event-publisher.js';
import { OutboxRepository } from './outbox.repository.js';

@Module({ imports: [RedisModule], providers: [OutboxRepository, { provide: EventPublisher, useClass: RedisEventPublisher }], exports: [OutboxRepository, EventPublisher] })
export class OutboxModule {}
