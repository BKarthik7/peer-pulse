import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createClient } from 'redis';
import { io, type Socket } from 'socket.io-client';
import type { INestApplication } from '@nestjs/common';
import type { TenantRole } from '@peer-pulse/contracts';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';
import { OutboxWorker } from './outbox.worker.js';
import { RealtimeBus } from './realtime-bus.js';
import { PresenceService } from './presence.service.js';
import { LiveSessionClient } from '../../web/src/live-session-client.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const classId = randomUUID();
const projectId = randomUUID();
const sessionId = randomUUID();
const users = { admin: randomUUID(), teacher: randomUUID(), peer: randomUUID(), outsider: randomUUID(), unassigned: randomUUID() };
type User = keyof typeof users;
const roleOf = (user: User): TenantRole => user === 'unassigned' ? 'teacher' : user === 'outsider' ? 'peer' : user;
const apps: INestApplication[] = [];
const urls: string[] = [];
const sockets: Socket[] = [];
let owner: Pool;
let redis: ReturnType<typeof createClient>;

beforeAll(async () => {
  owner = new Pool({ connectionString: inject('databaseUrl') });
  for (const [user, id] of Object.entries(users)) await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://live.test',$2,$3)", [id, id, user]);
  for (const id of [tenantId, otherTenantId]) {
    await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Live','https://live.test','peerpulse')", [id, `live-${id}`]);
    for (const [user, userId] of Object.entries(users)) await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [id, userId, roleOf(user as User)]);
    await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Live','2026',$3)", [id, classId, users.admin]);
    await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [id, classId, users.teacher]);
    await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [id, classId, users.peer]);
    await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Live project',4,$4)", [id, projectId, classId, users.admin]);
    await owner.query("INSERT INTO pulse.meeting_sessions(tenant_id,id,project_id,title,created_by) VALUES($1,$2,$3,'Live session',$4)", [id, sessionId, projectId, users.admin]);
  }
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  vi.stubEnv('REALTIME_ENABLED', 'true');
  for (let index = 0; index < 2; index++) {
    const app = await createApplication(true);
    await app.listen(0, '127.0.0.1');
    apps.push(app);
    urls.push(await app.getUrl());
    await vi.waitFor(() => expect(app.get(RealtimeBus).ready).toBe(true));
  }
  redis = createClient({ url: inject('redisUrl') });
  redis.on('error', () => {});
  await redis.connect();
});

beforeEach(async () => {
  await owner.query('DELETE FROM pulse.event_outbox WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner.query("UPDATE pulse.meeting_sessions SET status='draft',revision=0,closed_at=NULL WHERE tenant_id=ANY($1)", [[tenantId, otherTenantId]]);
  await owner.query('UPDATE pulse.memberships SET active=true,authorization_version=0 WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
});

afterEach(async () => {
  sockets.splice(0).forEach(socket => socket.disconnect());
  for (const id of [tenantId, otherTenantId]) await vi.waitFor(async () => expect((await apps[0]!.get(PresenceService).update(id, sessionId, 'count')).connections).toBe(0));
});

afterAll(async () => {
  sockets.forEach(socket => socket.disconnect());
  await Promise.all(apps.map(app => app.close()));
  if (redis?.isOpen) redis.destroy();
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(users)]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function credentials(user: User = 'peer', tenant = tenantId) {
  const sessions = apps[0]!.get(LoginSessionService);
  const login = await sessions.create({ tenantId: tenant, userId: users[user], role: roleOf(user), displayName: user });
  return { ...login, cookie: `${sessions.cookieName(tenant)}=${login.token}` };
}

function socketFor(login: Awaited<ReturnType<typeof credentials>>, server = 0, tenant = tenantId, options: { origin?: string; csrfToken?: string; cookie?: string; session?: string } = {}) {
  const socket = io(urls[server]!, { path: '/live/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 3000, extraHeaders: { origin: options.origin ?? 'http://localhost:5173', cookie: options.cookie ?? login.cookie }, auth: { tenantId: tenant, sessionId: options.session ?? sessionId, csrfToken: options.csrfToken ?? login.csrfToken } });
  sockets.push(socket);
  return socket;
}

async function connect(user: User = 'peer', server = 0, tenant = tenantId) {
  const login = await credentials(user, tenant);
  const socket = socketFor(login, server, tenant);
  const initial = await new Promise<any>((resolve, reject) => {
    socket.once('session.snapshot', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  return { socket, login, initial };
}

function rejected(socket: Socket) {
  return new Promise<Error & { data?: { code: string } }>((resolve, reject) => {
    socket.once('connect_error', resolve);
    socket.once('session.snapshot', () => reject(new Error('Unauthorized connection succeeded')));
    socket.connect();
  });
}

async function request(path: string, login: Awaited<ReturnType<typeof credentials>>, method: string, body?: unknown) {
  return fetch(`${urls[0]}/api/tenants/${tenantId}/${path}`, { method, headers: { cookie: login.cookie, origin: 'http://localhost:5173', 'x-csrf-token': login.csrfToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
}

it('authenticates cookies and CSRF, binds one class session, and rejects unauthorized origins', async () => {
  const connected = await connect();
  expect(connected.initial.snapshot).toMatchObject({ id: sessionId, revision: 0 });
  expect(connected.initial.presence).toEqual({ connections: 1, participants: 1 });
  const login = await credentials();
  expect((await rejected(socketFor(login, 0, tenantId, { csrfToken: 'x'.repeat(43) }))).data?.code).toBe('CSRF_INVALID');
  expect((await rejected(socketFor(login, 0, tenantId, { cookie: '' }))).data?.code).toBe('AUTH_REQUIRED');
  expect((await rejected(socketFor(login, 0, tenantId, { session: randomUUID() }))).data?.code).toBe('SESSION_NOT_FOUND');
  expect((await rejected(socketFor(login, 0, tenantId, { origin: 'https://attacker.test' }))).message).toContain('websocket');
  for (const user of ['outsider', 'unassigned'] as const) expect((await rejected(socketFor(await credentials(user)))).data?.code).toBe('CLASS_NOT_FOUND');
});

it('fans committed changes across API pods without exposing another tenant with the same session ID', async () => {
  const local = await connect('teacher', 0);
  const remote = await connect('peer', 1);
  const foreign = await connect('peer', 1, otherTenantId);
  const received: any[][] = [[], [], []];
  [local, remote, foreign].forEach((connection, index) => connection.socket.on('session.changed', event => received[index]!.push(event)));
  expect((await request(`sessions/${sessionId}/commands`, local.login, 'POST', { expectedRevision: 0, action: 'open_lobby' })).status).toBe(201);
  await apps[0]!.get(OutboxWorker).runTenant(tenantId);
  await vi.waitFor(() => {
    expect(received[0]).toContainEqual(expect.objectContaining({ tenantId, revision: 1 }));
    expect(received[1]).toContainEqual(expect.objectContaining({ tenantId, revision: 1 }));
  });
  expect(received[2]).toEqual([]);
  const recovered = await remote.socket.timeout(3000).emitWithAck('session.sync', { knownRevision: 0 });
  expect(recovered).toMatchObject({ ok: true, data: { snapshot: { status: 'lobby', revision: 1 }, resync: true } });
});

it('recovers a revision gap through a snapshot and refuses tenant or session switching in sync payloads', async () => {
  const peer = await connect();
  const teacher = await credentials('teacher');
  for (const [expectedRevision, action] of [[0, 'open_lobby'], [1, 'start_live']] as const) expect((await request(`sessions/${sessionId}/commands`, teacher, 'POST', { expectedRevision, action })).status).toBe(201);
  const sync = await peer.socket.timeout(3000).emitWithAck('session.sync', { knownRevision: 0 });
  expect(sync).toMatchObject({ ok: true, data: { snapshot: { revision: 2, status: 'live' }, resync: true } });
  const forged = await peer.socket.timeout(3000).emitWithAck('session.sync', { tenantId: otherTenantId, sessionId: randomUUID() });
  expect(forged).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  expect(forged.error.errorId).toMatch(/^[a-f0-9-]{36}$/);
  expect(forged.error.traceId).toMatch(/^[a-f0-9]{32}$/);
});

it('shares expiring presence across pods and counts one person with two connections once', async () => {
  const first = await connect('peer', 0);
  const second = await connect('peer', 1);
  const sync = await first.socket.timeout(3000).emitWithAck('session.sync', {});
  expect(sync.data.presence).toEqual({ connections: 2, participants: 1 });
  second.socket.disconnect();
  await vi.waitFor(async () => expect((await apps[0]!.get(PresenceService).update(tenantId, sessionId, 'count')).connections).toBe(1));
  const key = `pulse:{${tenantId}}:session:${sessionId}:presence`;
  await redis.zAdd(key, { score: 0, value: `${randomUUID()}:crashed-pod` });
  expect((await apps[0]!.get(PresenceService).update(tenantId, sessionId, 'count')).connections).toBe(1);
});

it('enforces the global connection cap across pods without relying on process memory', async () => {
  const key = `pulse:{${tenantId}}:session:${sessionId}:presence`;
  await redis.zAdd(key, Array.from({ length: 500 }, () => ({ score: Date.now() + 30_000, value: `${randomUUID()}:${randomUUID()}` })));
  try {
    const failure = await rejected(socketFor(await credentials(), 1));
    expect(failure.data?.code).toBe('SESSION_FULL');
    expect(await redis.zCard(key)).toBe(500);
  } finally {
    await redis.del(key);
  }
});

it('disconnects a remote socket after durable logout delivery', async () => {
  const connection = await connect('peer', 1);
  const ended: unknown[] = [];
  connection.socket.on('session.ended', message => ended.push(message));
  expect((await request('auth/session', connection.login, 'DELETE')).status).toBe(204);
  await apps[0]!.get(OutboxWorker).runTenant(tenantId);
  await vi.waitFor(() => expect(connection.socket.connected).toBe(false));
  expect(ended).toContainEqual({ code: 'AUTH_CHANGED' });
});

it('delivers repeated membership revisions and disconnects affected users on every change', async () => {
  const admin = await credentials('admin');
  for (const version of [1, 2]) {
    const connection = await connect('peer', 1);
    expect((await request(`members/${users.peer}`, admin, 'PATCH', { active: false })).status).toBe(200);
    await apps[0]!.get(OutboxWorker).runTenant(tenantId);
    await vi.waitFor(() => expect(connection.socket.connected).toBe(false));
    await owner.query('UPDATE pulse.memberships SET active=true WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.peer]);
    const events = await owner.query("SELECT revision FROM pulse.event_outbox WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type='auth.membership_changed' ORDER BY revision", [tenantId, users.peer]);
    expect(events.rows.map(event => event.revision)).toEqual(Array.from({ length: version }, (_, index) => index + 1));
  }
});

it('rechecks class access on each sync and disconnects after enrollment is removed', async () => {
  const connection = await connect();
  await owner.query('DELETE FROM pulse.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3', [tenantId, classId, users.peer]);
  try {
    const response = await connection.socket.timeout(3000).emitWithAck('session.sync', {});
    expect(response).toMatchObject({ ok: false, error: { code: 'CLASS_NOT_FOUND' } });
    await vi.waitFor(() => expect(connection.socket.connected).toBe(false));
  } finally {
    await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.peer]);
  }
});

it('expires idle connections through periodic authoritative checks without waiting for a client request', async () => {
  const connection = await connect();
  await owner.query("UPDATE pulse.login_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND id=$2", [tenantId, connection.login.sessionId]);
  await vi.waitFor(() => expect(connection.socket.connected).toBe(false), { timeout: 7000 });
});

it('bounds per-connection sync requests with a Redis rate limit', async () => {
  const connection = await connect();
  for (let index = 0; index < 20; index++) expect((await connection.socket.timeout(3000).emitWithAck('session.sync', {})).ok).toBe(true);
  const limited = await connection.socket.timeout(3000).emitWithAck('session.sync', {});
  expect(limited).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
});

it('drops live connections when the shared fanout connection fails', async () => {
  const connection = await connect('peer', 1);
  const subscriber = apps[1]!.get(RealtimeBus).subscriber;
  const info = await subscriber.clientId();
  await redis.clientKill({ filter: 'ID', id: Number(info) });
  await vi.waitFor(() => expect(connection.socket.connected).toBe(false));
  await vi.waitFor(() => expect(apps[1]!.get(RealtimeBus).ready).toBe(true), { timeout: 5000 });
  const recovered = await connect('peer', 1);
  expect(recovered.initial.snapshot.revision).toBe(0);
});

it('recovers a revision gap in the browser client and ignores repeated or older event notifications', async () => {
  const login = await credentials('peer');
  const revisions: number[] = [];
  const client = new LiveSessionClient({ url: urls[1]!, tenantId, sessionId, csrfToken: login.csrfToken }, { snapshot: snapshot => revisions.push(snapshot.revision) }, (url, options) => {
    const socket = io(url, { ...options, extraHeaders: { origin: 'http://localhost:5173', cookie: login.cookie } });
    sockets.push(socket);
    return socket;
  });
  try {
    client.connect();
    await vi.waitFor(() => expect(revisions).toEqual([0]));
    const teacher = await credentials('teacher');
    for (const [expectedRevision, action] of [[0, 'open_lobby'], [1, 'start_live']] as const) expect((await request(`sessions/${sessionId}/commands`, teacher, 'POST', { expectedRevision, action })).status).toBe(201);
    const event = { id: randomUUID(), tenantId, aggregateId: sessionId, revision: 2, type: 'session.live', traceId: null, createdAt: new Date().toISOString() };
    const channel = `pulse:{${tenantId}}:fanout`;
    await redis.publish(channel, JSON.stringify(event));
    await vi.waitFor(() => expect(revisions).toEqual([0, 2]));
    await redis.publish(channel, JSON.stringify(event));
    await redis.publish(channel, JSON.stringify({ ...event, id: randomUUID(), revision: 1, type: 'session.lobby' }));
    await client.sync();
    expect(revisions).toEqual([0, 2]);
  } finally {
    client.close();
  }
});

it('recovers the browser live client after fanout interruption and fetches state missed while disconnected', async () => {
  const login = await credentials('peer');
  const revisions: number[] = [];
  const states: string[] = [];
  let unavailable: ReturnType<typeof vi.spyOn> | undefined;
  const client = new LiveSessionClient({ url: urls[1]!, tenantId, sessionId, csrfToken: login.csrfToken, retryDelays: [50, 100, 250, 500, 1000] }, { snapshot: snapshot => revisions.push(snapshot.revision), connection: state => states.push(state) }, (url, options) => {
    const socket = io(url, { ...options, extraHeaders: { origin: 'http://localhost:5173', cookie: login.cookie } });
    sockets.push(socket);
    return socket;
  });
  try {
    client.connect();
    await vi.waitFor(() => expect(revisions).toEqual([0]));
    unavailable = vi.spyOn(apps[1]!.get(RealtimeBus), 'ready', 'get').mockReturnValue(false);
    const id = await apps[1]!.get(RealtimeBus).subscriber.clientId();
    await redis.clientKill({ filter: 'ID', id: Number(id) });
    await vi.waitFor(() => expect(states).toContain('reconnecting'));
    expect((await request(`sessions/${sessionId}/commands`, await credentials('teacher'), 'POST', { expectedRevision: 0, action: 'open_lobby' })).status).toBe(201);
    await apps[0]!.get(OutboxWorker).runTenant(tenantId);
    unavailable.mockRestore();
    await vi.waitFor(() => expect(revisions).toContain(1), { timeout: 5000 });
  } finally { client.close(); unavailable?.mockRestore(); }
});

it('bounds browser live retries when the server remains unavailable', async () => {
  const unavailable = vi.spyOn(apps[0]!.get(RealtimeBus), 'ready', 'get').mockReturnValue(false);
  const login = await credentials();
  const errors: string[] = [];
  const states: string[] = [];
  const client = new LiveSessionClient({ url: urls[0]!, tenantId, sessionId, csrfToken: login.csrfToken, retryDelays: [10, 20] }, { snapshot: () => {}, connection: state => states.push(state), error: error => errors.push(error.code) }, (url, options) => {
    const socket = io(url, { ...options, extraHeaders: { origin: 'http://localhost:5173', cookie: login.cookie } });
    sockets.push(socket);
    return socket;
  });
  try {
    client.connect();
    await vi.waitFor(() => expect(states).toContain('failed'));
    expect(errors).toEqual(['DEPENDENCY_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE']);
    await new Promise(resolve => setTimeout(resolve, 75));
    expect(errors).toHaveLength(3);
  } finally { client.close(); unavailable.mockRestore(); }
});

it('ends an expired browser login instead of repeatedly attempting to reconnect', async () => {
  const login = await credentials();
  await owner.query("UPDATE pulse.login_sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND id=$2", [tenantId, login.sessionId]);
  const errors: string[] = [];
  const ended: string[] = [];
  const client = new LiveSessionClient({ url: urls[0]!, tenantId, sessionId, csrfToken: login.csrfToken, retryDelays: [10, 20] }, { snapshot: () => {}, error: error => errors.push(error.code), ended: code => ended.push(code) }, (url, options) => {
    const socket = io(url, { ...options, extraHeaders: { origin: 'http://localhost:5173', cookie: login.cookie } });
    sockets.push(socket);
    return socket;
  });
  try {
    client.connect();
    await vi.waitFor(() => expect(ended).toEqual(['AUTH_REQUIRED']));
    await new Promise(resolve => setTimeout(resolve, 75));
    expect(errors).toEqual(['AUTH_REQUIRED']);
  } finally { client.close(); }
});
