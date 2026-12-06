import { afterAll, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createClient } from 'redis';
import type { INestApplication } from '@nestjs/common';
import { createApplication } from './application.js';
import { DatabaseService } from './database.js';
import { LoginSessionService } from './login-session.service.js';
import { OutboxRepository } from './outbox.repository.js';
import { EventPublisher } from './event-publisher.js';
import { OutboxWorker } from './outbox.worker.js';
import { eventOutbox } from './outbox.schema.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const userId = randomUUID();
const classId = randomUUID();
const projectId = randomUUID();
const teamId = randomUUID();
const stream = `pulse:{${tenantId}}:events`;
let owner: Pool;
let app: INestApplication;
let secondApp: INestApplication;
let repository: OutboxRepository;
let database: DatabaseService;
let redis: ReturnType<typeof createClient>;
let apiUrl: string;

beforeAll(async () => {
  owner = new Pool({ connectionString: inject('databaseUrl') });
  for (const id of [tenantId, otherTenantId]) await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Outbox','https://outbox.test','peerpulse')", [id, `outbox-${id}`]);
  await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://outbox.test',$2,'Admin')", [userId, userId]);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'admin')", [tenantId, userId]);
  await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Outbox','2026',$3)", [tenantId, classId, userId]);
  await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Project',4,$4)", [tenantId, projectId, classId, userId]);
  await owner.query("INSERT INTO pulse.teams(tenant_id,project_id,id,name,creation_hash,created_by) VALUES($1,$2,$3,'Team','fixture',$4)", [tenantId, projectId, teamId, userId]);
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  app = await createApplication(true);
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  secondApp = await createApplication(true);
  await secondApp.init();
  repository = app.get(OutboxRepository);
  database = app.get(DatabaseService);
  redis = createClient({ url: inject('redisUrl'), socket: { reconnectStrategy: false } });
  redis.on('error', () => {});
  await redis.connect();
});

beforeEach(async () => {
  await owner.query('DELETE FROM pulse.event_outbox WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
  for (const id of [tenantId, otherTenantId]) {
    const keys = await redis.keys(`pulse:{${id}}:*`);
    if (keys.length) await redis.del(keys);
  }
});

afterAll(async () => {
  await app?.close();
  await secondApp?.close();
  if (redis?.isOpen) redis.destroy();
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=$1', [userId]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function append(tenant = tenantId, count = 1) {
  await database.tenant(tenant, async db => {
    for (let index = 0; index < count; index++) await repository.append(db, tenant, randomUUID(), 0, 'session.created');
  });
}

async function createMeeting(id: string) {
  const sessions = app.get(LoginSessionService);
  const session = await sessions.create({ tenantId, userId, role: 'admin', displayName: 'Admin' });
  return fetch(`${apiUrl}/api/tenants/${tenantId}/projects/${projectId}/sessions`, { method: 'POST', headers: { cookie: `${sessions.cookieName(tenantId)}=${session.token}`, origin: 'http://localhost:5173', 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify({ id, title: 'Outbox meeting' }) });
}

it('keeps domain state, audit, and event creation in one HTTP transaction', async () => {
  const id = randomUUID();
  await owner.query(`CREATE FUNCTION pulse.reject_outbox_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.aggregate_id='${id}'::uuid THEN RAISE EXCEPTION 'deliberate outbox failure'; END IF; RETURN NEW; END $$`);
  await owner.query('CREATE TRIGGER reject_outbox_fixture BEFORE INSERT ON pulse.event_outbox FOR EACH ROW EXECUTE FUNCTION pulse.reject_outbox_fixture()');
  try {
    expect((await createMeeting(id)).status).toBe(500);
    expect((await owner.query('SELECT id FROM pulse.meeting_sessions WHERE tenant_id=$1 AND id=$2', [tenantId, id])).rowCount).toBe(0);
    expect((await owner.query('SELECT id FROM pulse.audit_events WHERE tenant_id=$1 AND subject_id=$2', [tenantId, id])).rowCount).toBe(0);
    expect((await owner.query('SELECT id FROM pulse.event_outbox WHERE tenant_id=$1 AND aggregate_id=$2', [tenantId, id])).rowCount).toBe(0);
  } finally {
    await owner.query('DROP TRIGGER reject_outbox_fixture ON pulse.event_outbox');
    await owner.query('DROP FUNCTION pulse.reject_outbox_fixture()');
  }
});

it('does not expose events to another worker before the source transaction commits', async () => {
  let release!: () => void;
  let inserted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { inserted = resolve; });
  const transaction = database.tenant(tenantId, async db => {
    await repository.append(db, tenantId, randomUUID(), 0, 'session.created');
    inserted();
    await gate;
  });
  await ready;
  try {
    expect(await secondApp.get(OutboxRepository).claim(tenantId)).toEqual([]);
  } finally {
    release();
    await transaction;
  }
  expect(await repository.claim(tenantId)).toHaveLength(1);
});

it('divides concurrent claims between workers without overlapping events', async () => {
  await append(tenantId, 12);
  const batches = await Promise.all([repository.claim(tenantId), secondApp.get(OutboxRepository).claim(tenantId)]);
  const ids = batches.flat().map(event => event.id);
  expect(ids).toHaveLength(12);
  expect(new Set(ids).size).toBe(12);
});

it('recovers a crash after publishing, deduplicates replay, and fences stale acknowledgements', async () => {
  await append();
  const first = (await repository.claim(tenantId))[0]!;
  await app.get(EventPublisher).publish(first);
  expect(await redis.xLen(stream)).toBe(1);
  await owner.query("UPDATE pulse.event_outbox SET leased_until=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND id=$2", [tenantId, first.id]);
  const recovered = (await secondApp.get(OutboxRepository).claim(tenantId))[0]!;
  expect(recovered.id).toBe(first.id);
  expect(recovered.leaseToken).not.toBe(first.leaseToken);
  expect(recovered.attempts).toBe(2);
  expect(await repository.acknowledge(first)).toEqual([]);
  expect(await repository.retry(first, 'stale-attempt')).toEqual([]);
  await secondApp.get(EventPublisher).publish(recovered);
  await repository.acknowledge(recovered);
  expect(await redis.xLen(stream)).toBe(1);
  expect(await repository.claim(tenantId)).toEqual([]);
});

it('retains failed delivery with backoff and recovers through a replacement worker', async () => {
  await append();
  // Use a refused loopback connection to exercise real transport failure.
  vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
  const unavailable = await createApplication(true);
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  try {
    await unavailable.get(OutboxWorker).runTenant(tenantId);
  } finally {
    await unavailable.close();
  }
  const failed = (await owner.query('SELECT * FROM pulse.event_outbox WHERE tenant_id=$1', [tenantId])).rows[0];
  expect(failed.attempts).toBe(1);
  expect(failed.delivered_at).toBeNull();
  expect(failed.error_fingerprint).toMatch(/^[a-f0-9]{24}$/);
  expect(failed.available_at.getTime()).toBeGreaterThan(failed.created_at.getTime());
  expect(await repository.claim(tenantId)).toEqual([]);
  await owner.query("UPDATE pulse.event_outbox SET available_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1", [tenantId]);
  await secondApp.get(OutboxWorker).runTenant(tenantId);
  const delivered = (await owner.query('SELECT * FROM pulse.event_outbox WHERE tenant_id=$1', [tenantId])).rows[0];
  expect(delivered.delivered_at).toBeInstanceOf(Date);
  expect(delivered.attempts).toBe(2);
  expect(delivered.error_fingerprint).toBeNull();
  expect(await redis.xLen(stream)).toBe(1);
});

it('keeps claims, database policies, Redis streams, and fanout scoped to their tenant', async () => {
  await append();
  await append(otherTenantId);
  const visible = await database.tenant(tenantId, db => db.select().from(eventOutbox));
  expect(visible).toHaveLength(1);
  await expect(database.tenant(tenantId, db => repository.append(db, otherTenantId, randomUUID(), 0, 'session.created'))).rejects.toThrow();
  const events = await repository.claim(tenantId);
  expect(events.every(event => event.tenantId === tenantId)).toBe(true);
  await app.get(EventPublisher).publish(events[0]!);
  const serialized = (await redis.xRange(stream, '-', '+'))?.[0]?.message.event;
  if (!serialized) throw new Error('Expected a serialized event in the tenant stream');
  const payload = JSON.parse(serialized);
  expect(payload).toMatchObject({ tenantId, id: events[0]!.id, type: 'session.created' });
  expect(await redis.xLen(`pulse:{${otherTenantId}}:events`)).toBe(0);
});

it('advances expired rounds in a worker without a client snapshot request', async () => {
  const id = randomUUID();
  const roundId = randomUUID();
  await owner.query("INSERT INTO pulse.meeting_sessions(tenant_id,id,project_id,title,status,created_by) VALUES($1,$2,$3,'Expired','live',$4)", [tenantId, id, projectId, userId]);
  await owner.query("INSERT INTO pulse.presentation_rounds(tenant_id,id,session_id,project_id,team_id,position,status,presentation_seconds,evaluation_seconds,started_at,presentation_deadline) VALUES($1,$2,$3,$4,$5,1,'presenting',30,30,clock_timestamp()-interval '150 seconds',clock_timestamp()-interval '100 seconds')", [tenantId, roundId, id, projectId, teamId]);
  await app.get(OutboxWorker).runTenant(tenantId);
  const round = (await owner.query('SELECT status FROM pulse.presentation_rounds WHERE tenant_id=$1 AND id=$2', [tenantId, roundId])).rows[0];
  expect(round.status).toBe('completed');
  const session = (await owner.query('SELECT revision FROM pulse.meeting_sessions WHERE tenant_id=$1 AND id=$2', [tenantId, id])).rows[0];
  expect(session.revision).toBe(2);
  const events = await owner.query('SELECT delivered_at FROM pulse.event_outbox WHERE tenant_id=$1 AND aggregate_id=$2', [tenantId, id]);
  expect(events.rows).toHaveLength(2);
  expect(events.rows.every(event => event.delivered_at instanceof Date)).toBe(true);
});

it('runs delivery from the application lifecycle and fans out a committed HTTP event', async () => {
  const subscriber = redis.duplicate();
  subscriber.on('error', () => {});
  await subscriber.connect();
  const messages: Array<{ tenantId: string; aggregateId: string; revision: number }> = [];
  await subscriber.subscribe(`pulse:{${tenantId}}:fanout`, message => messages.push(JSON.parse(message)));
  vi.stubEnv('OUTBOX_WORKER_ENABLED', 'true');
  const automatic = await createApplication(true);
  const tenantRegistry = vi.spyOn(automatic.get(OutboxRepository), 'tenantIds').mockResolvedValue([tenantId]);
  vi.stubEnv('OUTBOX_WORKER_ENABLED', 'false');
  try {
    await automatic.init();
    const id = randomUUID();
    expect((await createMeeting(id)).status).toBe(201);
    await vi.waitFor(async () => {
      const result = await owner.query('SELECT delivered_at FROM pulse.event_outbox WHERE tenant_id=$1 AND aggregate_id=$2', [tenantId, id]);
      expect(result.rows[0]?.delivered_at).toBeInstanceOf(Date);
    }, { timeout: 5000 });
    expect(messages).toContainEqual(expect.objectContaining({ tenantId, aggregateId: id, revision: 0 }));
  } finally {
    await automatic.close();
    tenantRegistry.mockRestore();
    subscriber.destroy();
  }
});

it('waits for in-flight delivery before shutting down infrastructure clients', async () => {
  await append();
  vi.stubEnv('OUTBOX_WORKER_ENABLED', 'true');
  const automatic = await createApplication(true);
  const tenantRegistry = vi.spyOn(automatic.get(OutboxRepository), 'tenantIds').mockResolvedValue([tenantId]);
  vi.stubEnv('OUTBOX_WORKER_ENABLED', 'false');
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const publisher = automatic.get(EventPublisher);
  const publish = publisher.publish.bind(publisher);
  vi.spyOn(publisher, 'publish').mockImplementation(async event => { entered(); await gate; await publish(event); });
  await automatic.init();
  await started;
  let closed = false;
  const closing = automatic.close().then(() => { closed = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(closed).toBe(false);
  } finally {
    release();
    await closing;
    tenantRegistry.mockRestore();
  }
  expect((await owner.query('SELECT delivered_at FROM pulse.event_outbox WHERE tenant_id=$1', [tenantId])).rows[0]?.delivered_at).toBeInstanceOf(Date);
});
