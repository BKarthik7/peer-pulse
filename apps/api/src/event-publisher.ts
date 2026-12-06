import { Inject, Injectable } from '@nestjs/common';
import type { OutboxRecord } from './outbox.schema.js';
import { RedisService } from './redis.service.js';

export abstract class EventPublisher {
  abstract publish(event: OutboxRecord): Promise<void>;
}

// The stream write, duplicate marker, and fanout happen as one Redis operation.
const publishScript = `
if redis.call('EXISTS',KEYS[1])==1 then return 0 end
redis.call('XADD',KEYS[2],'MAXLEN','~',10000,'*','event',ARGV[1])
redis.call('PUBLISH',KEYS[3],ARGV[1])
redis.call('SET',KEYS[1],'1','EX',86400)
return 1`;

@Injectable()
export class RedisEventPublisher extends EventPublisher {
  constructor(@Inject(RedisService) private readonly redis: RedisService) { super(); }

  async publish(event: OutboxRecord): Promise<void> {
    const client = await this.redis.ready();
    const payload = JSON.stringify({ id: event.id, tenantId: event.tenantId, aggregateId: event.aggregateId, revision: event.revision, type: event.eventType, traceId: event.traceId, createdAt: event.createdAt.toISOString() });
    const prefix = `pulse:{${event.tenantId}}`;
    await client.eval(publishScript, { keys: [`${prefix}:delivered:${event.id}`, `${prefix}:events`, `${prefix}:fanout`], arguments: [payload] });
  }
}
