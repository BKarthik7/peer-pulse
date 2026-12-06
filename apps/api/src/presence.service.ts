import { Inject, Injectable } from '@nestjs/common';
import { RedisService } from './redis.service.js';
import { ApiError } from './errors.js';

const presenceScript = `
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
if ARGV[1]=='remove' then redis.call('ZREM',KEYS[1],ARGV[2]) end
if ARGV[1]=='touch' then
  if not redis.call('ZSCORE',KEYS[1],ARGV[2]) and redis.call('ZCARD',KEYS[1])>=500 then return {-1,0} end
  redis.call('ZADD',KEYS[1],now+30000,ARGV[2])
end
redis.call('EXPIRE',KEYS[1],60)
local users={}
local count=0
for _,member in ipairs(redis.call('ZRANGE',KEYS[1],0,-1)) do
  local user=string.match(member,'^([^:]+):')
  if not users[user] then users[user]=true count=count+1 end
end
return {redis.call('ZCARD',KEYS[1]),count}`;

@Injectable()
export class PresenceService {
  constructor(@Inject(RedisService) private readonly redis: RedisService) {}

  async update(tenantId: string, sessionId: string, action: 'touch' | 'remove' | 'count', member = '') {
    const client = await this.redis.ready();
    const result = await client.eval(presenceScript, { keys: [`pulse:{${tenantId}}:session:${sessionId}:presence`], arguments: [action, member] }) as number[];
    if (result[0] === -1) throw new ApiError('SESSION_FULL', 409, 'This session has reached its connection limit.');
    return { connections: result[0]!, participants: result[1]! };
  }

  async requireRateLimit(tenantId: string, connectionId: string) {
    const client = await this.redis.ready();
    const count = await client.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],10) end; return n", { keys: [`pulse:{${tenantId}}:rate:${connectionId}`], arguments: [] }) as number;
    if (count > 20) throw new ApiError('RATE_LIMITED', 429, 'Wait briefly before requesting another update.');
  }
}
