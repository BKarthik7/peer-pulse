import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { chromium, type Browser } from '@playwright/test';
import { AccessToken } from 'livekit-server-sdk';
import { jwtVerify, SignJWT } from 'jose';
import type { INestApplication } from '@nestjs/common';
import type { TenantRole } from '@peer-pulse/contracts';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';
import { MediaControl, mediaIdentity, mediaRoomName } from './media-control.js';
import { MediaService } from './media.service.js';
import { MediaWorker } from './media.worker.js';
import { OutboxRepository } from './outbox.repository.js';
import { DatabaseService } from './database.js';
import { tenants } from './schema.js';
import { eq } from 'drizzle-orm';
import { freePort, startLiveKit } from '../../../tests/livekit-server.js';

const tenantId = randomUUID();
const otherTenantId = randomUUID();
const classId = randomUUID();
const projectId = randomUUID();
const sessionId = randomUUID();
const users = { admin: randomUUID(), teacher: randomUUID(), peer: randomUUID(), outsider: randomUUID(), unassigned: randomUUID() };
type User = keyof typeof users;
const roleOf = (user: User): TenantRole => user === 'unassigned' ? 'teacher' : user === 'outsider' ? 'peer' : user;
const apiKey = 'test-' + randomUUID();
const apiSecret = randomBytes(40).toString('base64url');
const gatewaySecret = randomBytes(36).toString('base64url');
let owner: Pool;
let app: INestApplication;
let browser: Browser;
let native: Awaited<ReturnType<typeof startLiveKit>>;
let port: number;
let apiUrl: string;

beforeAll(async () => {
  owner = new Pool({ connectionString: inject('databaseUrl') });
  for (const [user, id] of Object.entries(users)) await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://media.test',$2,$3)", [id, id, user]);
  for (const id of [tenantId, otherTenantId]) {
    await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Media','https://media.test','peerpulse')", [id, `media-${id}`]);
    for (const [user, userId] of Object.entries(users)) await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [id, userId, roleOf(user as User)]);
    await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Media','2026',$3)", [id, classId, users.admin]);
    await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [id, classId, users.teacher]);
    await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [id, classId, users.peer]);
    await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Media project',4,$4)", [id, projectId, classId, users.admin]);
    await owner.query("INSERT INTO pulse.meeting_sessions(tenant_id,id,project_id,title,status,created_by) VALUES($1,$2,$3,'Media meeting','lobby',$4)", [id, sessionId, projectId, users.admin]);
  }
  port = await freePort();
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  vi.stubEnv('LIVEKIT_URL', `http://127.0.0.1:${port}`);
  vi.stubEnv('LIVEKIT_PUBLIC_URL', `ws://127.0.0.1:${port}`);
  vi.stubEnv('LIVEKIT_API_KEY', apiKey);
  vi.stubEnv('LIVEKIT_API_SECRET', apiSecret);
  vi.stubEnv('MEDIA_GATEWAY_SECRET', gatewaySecret);
  app = await createApplication(true);
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
  native = await startLiveKit({ port, apiKey, apiSecret, webhookUrl: `${apiUrl}/api/media/webhook` });
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
});

afterAll(async () => {
  await browser?.close();
  await native?.close();
  await app?.close();
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, otherTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(users)]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function login(user: User = 'peer', tenant = tenantId) {
  const sessions = app.get(LoginSessionService);
  const session = await sessions.create({ tenantId: tenant, userId: users[user], role: roleOf(user), displayName: user });
  return { ...session, cookie: `${sessions.cookieName(tenant)}=${session.token}` };
}

async function requestAccess(credentials: Awaited<ReturnType<typeof login>>, connectionId = randomUUID(), tenant = tenantId, meeting = sessionId) {
  return fetch(`${apiUrl}/api/tenants/${tenant}/sessions/${meeting}/media/access`, { method: 'POST', headers: { cookie: credentials.cookie, origin: 'http://localhost:5173', 'x-csrf-token': credentials.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify({ connectionId }) });
}

async function grant(credentials?: Awaited<ReturnType<typeof login>>) {
  const response = await requestAccess(credentials ?? await login());
  expect(response.status).toBe(201);
  return response.json();
}

async function openMedia(access: { serverUrl: string; token: string }) {
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
    await page.evaluate(async value => {
      const room = new (window as any).LivekitClient.Room();
      (window as any).mediaRoom = room;
      await room.connect(value.serverUrl, value.token);
    }, access);
    return page;
  } catch (error) { await page.close(); throw error; }
}

function eventFor(connectionId: string, type = 'participant_joined', override: Record<string, unknown> = {}) {
  return { id: randomUUID(), event: type, createdAt: Math.floor(Date.now() / 1000), room: { name: mediaRoomName(tenantId, sessionId), sid: 'RM_fixture' }, participant: { identity: mediaIdentity(connectionId), sid: 'PA_fixture_' + connectionId }, ...override };
}

async function handshake(token: string, credentials: Awaited<ReturnType<typeof login>>, overrides: Record<string, string | undefined> = {}) {
  const headers = Object.fromEntries(Object.entries({
    'x-media-gateway-secret': gatewaySecret, 'x-media-token': token,
    cookie: credentials.cookie, 'x-media-origin': 'http://localhost:5173',
    'x-media-path': '/media/rtc', 'x-media-upgrade': 'websocket', ...overrides,
  }).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return fetch(`${apiUrl}/internal/media/authorize`, { headers });
}

async function signedGrant(connectionId: string, video: Record<string, unknown> = {}, claims: Record<string, unknown> = {}, algorithm = 'HS256') {
  return new SignJWT({ iss: apiKey, sub: mediaIdentity(connectionId), exp: Math.floor(Date.now() / 1000) + 60, video: { room: mediaRoomName(tenantId, sessionId), roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, canUpdateOwnMetadata: false, canPublishSources: [], ...video }, ...claims }).setProtectedHeader({ alg: algorithm }).sign(new TextEncoder().encode(apiSecret));
}

it('gates signaling with a private secret, strict origin and the exact login cookie bound to the grant', async () => {
  const credentials = await login();
  const access = await grant(credentials);
  expect((await handshake(access.token, credentials)).status).toBe(204);
  expect((await handshake(access.token, credentials, { 'x-media-path': '/media/rtc/v1' })).status).toBe(204);
  expect((await handshake(access.token, credentials, { 'x-media-path': '/media/rtc/validate', 'x-media-upgrade': undefined, 'x-media-origin': undefined })).status).toBe(204);
  for (const override of [
    { 'x-media-gateway-secret': undefined }, { 'x-media-gateway-secret': 'wrong' },
    { cookie: undefined }, { 'x-media-origin': 'https://attacker.test' },
    { 'x-media-origin': undefined }, { 'x-media-path': '/twirp/livekit.RoomService/DeleteRoom' },
    { 'x-media-upgrade': undefined },
  ]) expect((await handshake(access.token, credentials, override)).status).toBe(403);
  expect((await handshake(access.token, await login())).status).toBe(403);
  expect((await handshake(access.token, await login('teacher'))).status).toBe(403);
  expect((await handshake(access.token, credentials, { 'x-media-token': access.token + 'x' })).status).toBe(403);
});

it('rejects cached media grants immediately after logout, role changes, class removal and tenant disablement', async () => {
  const credentials = await login();
  const access = await grant(credentials);
  const checks = [
    ["UPDATE pulse.login_sessions SET revoked_at=now() WHERE tenant_id=$1 AND id=$2", "UPDATE pulse.login_sessions SET revoked_at=null WHERE tenant_id=$1 AND id=$2", [tenantId, credentials.sessionId]],
    ["UPDATE pulse.memberships SET authorization_version=authorization_version+1 WHERE tenant_id=$1 AND user_id=$2", "UPDATE pulse.memberships SET authorization_version=authorization_version-1 WHERE tenant_id=$1 AND user_id=$2", [tenantId, users.peer]],
    ["DELETE FROM pulse.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3", "INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)", [tenantId, classId, users.peer]],
    ["UPDATE pulse.tenants SET enabled=false WHERE id=$1", "UPDATE pulse.tenants SET enabled=true WHERE id=$1", [tenantId]],
    ["UPDATE pulse.meeting_sessions SET status='closed',closed_at=now() WHERE tenant_id=$1 AND id=$2", "UPDATE pulse.meeting_sessions SET status='lobby',closed_at=null WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]],
  ] as const;
  for (const [change, restore, parameters] of checks) {
    await owner.query(change, [...parameters]);
    try { expect((await handshake(access.token, credentials)).status).toBe(403); }
    finally { await owner.query(restore, [...parameters]); }
    expect((await handshake(access.token, credentials)).status).toBe(204);
  }
});

it('rejects permissive or privileged JWT claims, wrong rooms, expired tokens and unapproved algorithms', async () => {
  const credentials = await login();
  const access = await grant(credentials);
  for (const video of [
    { canPublish: true }, { canPublishData: true }, { canSubscribe: undefined },
    { roomAdmin: true }, { roomCreate: true }, { agent: true }, { destinationRoom: 'other' },
    { canPublishSources: ['camera'] }, { canUpdateOwnMetadata: true },
    { room: mediaRoomName(otherTenantId, sessionId) },
  ]) expect((await handshake(await signedGrant(access.connectionId, video), credentials)).status).toBe(403);
  for (const claims of [{ exp: undefined }, { exp: 1 }, { iss: 'other' }, { sip: { admin: true } }, { roomConfig: {} }]) expect((await handshake(await signedGrant(access.connectionId, {}, claims), credentials)).status).toBe(403);
  expect((await handshake(await signedGrant(access.connectionId, {}, {}, 'HS512'), credentials)).status).toBe(403);
});

it('checks cached refreshed publisher sources against current screen ownership and lease expiry', async () => {
  const credentials = await login('teacher');
  const access = await grant(credentials);
  await owner.query("UPDATE pulse.meeting_sessions SET status='live' WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]);
  await owner.query('INSERT INTO pulse.stage_slots(tenant_id,session_id,slot,connection_id,expires_at,camera_requested,granted_by) VALUES($1,$2,1,$3,now()+interval \'20 seconds\',true,$4)', [tenantId, sessionId, access.connectionId, users.admin]);
  await owner.query('UPDATE pulse.media_connections SET screen_requested=true WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId]);
  const camera = await signedGrant(access.connectionId, { canPublish: true, canPublishSources: ['camera', 'microphone'] });
  const screen = await signedGrant(access.connectionId, { canPublish: true, canPublishSources: ['camera', 'microphone', 'screen_share', 'screen_share_audio'] });
  try {
    expect((await handshake(screen, credentials)).status).toBe(204);
    await owner.query('UPDATE pulse.media_connections SET screen_requested=false WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId]);
    expect((await handshake(screen, credentials)).status).toBe(403);
    expect((await handshake(camera, credentials)).status).toBe(204);
    await owner.query("UPDATE pulse.stage_slots SET expires_at=now()-interval '1 second' WHERE tenant_id=$1 AND connection_id=$2", [tenantId, access.connectionId]);
    expect((await handshake(camera, credentials)).status).toBe(403);
    expect((await handshake(access.token, credentials)).status).toBe(204);
  } finally {
    await owner.query('DELETE FROM pulse.stage_slots WHERE tenant_id=$1 AND connection_id=$2', [tenantId, access.connectionId]);
    await owner.query("UPDATE pulse.meeting_sessions SET status='lobby' WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]);
  }
});

async function sendEvent(event: ReturnType<typeof eventFor>, bodyOverride?: string, signed = true) {
  const original = JSON.stringify(event);
  const token = new AccessToken(apiKey, apiSecret, { ttl: 60 });
  token.sha256 = createHash('sha256').update(original).digest('base64');
  return fetch(`${apiUrl}/api/media/webhook`, { method: 'POST', headers: { 'content-type': 'application/webhook+json', ...(signed ? { authorization: await token.toJwt() } : {}) }, body: bodyOverride ?? original });
}

it('issues short-lived explicit subscribe-only grants for an authorized tenant room', async () => {
  const credentials = await login();
  const id = randomUUID();
  const response = await requestAccess(credentials, id);
  expect(response.status).toBe(201);
  const access = await response.json();
  const { payload } = await jwtVerify(access.token, new TextEncoder().encode(apiSecret), { issuer: apiKey, algorithms: ['HS256'] });
  expect(payload.sub).toBe(mediaIdentity(id));
  expect(payload.exp! - payload.nbf!).toBe(60);
  expect(payload.video).toMatchObject({ room: mediaRoomName(tenantId, sessionId), roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false, canUpdateOwnMetadata: false });
  expect(access.participantIdentity).not.toContain(users.peer);
  const rooms = await app.get(MediaControl).rooms.listRooms([access.roomName]);
  expect(rooms[0]!.maxParticipants).toBe(500);
  expect((await requestAccess(credentials, id)).status).toBe(201);
});

it('denies unassigned teachers, unenrolled peers, foreign cookies, draft meetings, and reused connection IDs', async () => {
  for (const user of ['outsider', 'unassigned'] as const) expect((await requestAccess(await login(user))).status).toBe(404);
  const credentials = await login();
  expect((await requestAccess(credentials, randomUUID(), otherTenantId)).status).toBe(401);
  expect((await requestAccess(credentials, randomUUID(), tenantId, randomUUID())).status).toBe(404);
  const id = randomUUID();
  expect((await requestAccess(credentials, id)).status).toBe(201);
  expect((await requestAccess(await login('teacher'), id)).status).toBe(409);
  await owner.query("UPDATE pulse.meeting_sessions SET status='draft' WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]);
  try { expect((await requestAccess(credentials)).status).toBe(409); }
  finally { await owner.query("UPDATE pulse.meeting_sessions SET status='lobby' WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]); }
});

it('verifies the raw webhook body and rejects missing signatures and tampered payloads', async () => {
  const access = await grant();
  const event = eventFor(access.connectionId);
  expect((await sendEvent(event, undefined, false)).status).toBe(401);
  expect((await sendEvent(event, JSON.stringify({ ...event, event: 'participant_left' }))).status).toBe(401);
  const oversized = await fetch(`${apiUrl}/api/media/webhook`, { method: 'POST', headers: { 'content-type': 'application/webhook+json' }, body: 'x'.repeat(70_000) });
  expect(oversized.status).toBe(413);
  expect((await oversized.json()).error.traceId).toBe(oversized.headers.get('x-trace-id'));
});

it('processes duplicate events once and rejects reusing an event ID with a different signed body', async () => {
  const access = await grant();
  const event = eventFor(access.connectionId);
  for (let index = 0; index < 2; index++) expect((await sendEvent(event)).status).toBe(202);
  const receipts = await owner.query('SELECT event_id FROM pulse.media_webhook_receipts WHERE tenant_id=$1 AND event_id=$2', [tenantId, event.id]);
  expect(receipts.rowCount).toBe(1);
  expect((await sendEvent({ ...event, event: 'participant_left' })).status).toBe(409);
  const connection = (await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0];
  expect(connection.connected).toBe(true);
});

it('ignores stale departures from an older participant SID and resolves same-second leave-before-join ordering', async () => {
  const access = await grant();
  const joined = eventFor(access.connectionId);
  expect((await sendEvent(joined)).status).toBe(202);
  const newer = eventFor(access.connectionId, 'participant_joined', { participant: { identity: access.participantIdentity, sid: 'PA_new_generation' } });
  expect((await sendEvent(newer)).status).toBe(202);
  expect((await sendEvent({ ...joined, id: randomUUID(), event: 'participant_left' })).status).toBe(202);
  let record = (await owner.query('SELECT connected,participant_sid FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0];
  expect(record).toMatchObject({ connected: true, participant_sid: 'PA_new_generation' });
  const second = await grant();
  const left = eventFor(second.connectionId, 'participant_left');
  expect((await sendEvent(left)).status).toBe(202);
  expect((await sendEvent({ ...left, id: randomUUID(), event: 'participant_joined' })).status).toBe(202);
  record = (await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, second.connectionId])).rows[0];
  expect(record.connected).toBe(false);
});

it('stores failed removal for retry and cleans it up through the media worker', async () => {
  const event = eventFor(randomUUID());
  const removal = vi.spyOn(app.get(MediaControl).rooms, 'removeParticipant').mockRejectedValueOnce(new Error('deliberate media dependency failure'));
  expect((await sendEvent(event)).status).toBe(202);
  const pending = await owner.query('SELECT identity FROM pulse.media_removals WHERE tenant_id=$1 AND identity=$2', [tenantId, event.participant.identity]);
  expect(pending.rowCount).toBe(1);
  removal.mockRestore();
  await app.get(MediaWorker).runTenant(tenantId);
  expect((await owner.query('SELECT identity FROM pulse.media_removals WHERE tenant_id=$1 AND identity=$2', [tenantId, event.participant.identity])).rowCount).toBe(0);
});

it('finds disabled institutions for cleanup without granting general access to their registry data', async () => {
  await owner.query('UPDATE pulse.tenants SET enabled=false WHERE id=$1', [otherTenantId]);
  try {
    expect(await app.get(OutboxRepository).tenantIds()).toContain(otherTenantId);
    const visible = await app.get(DatabaseService).control(db => db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, otherTenantId)));
    expect(visible).toEqual([]);
  }
  finally { await owner.query('UPDATE pulse.tenants SET enabled=true WHERE id=$1', [otherTenantId]); }
});

it('connects a real browser to self-hosted LiveKit, receives its signed join webhook, and removes it after logout', async () => {
  const credentials = await login();
  const access = await grant(credentials);
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
    const connected = await page.evaluate(async value => {
      const sdk = (window as any).LivekitClient;
      const room = new sdk.Room();
      (window as any).mediaRoom = room;
      await room.connect(value.serverUrl, value.token);
      return { state: room.state, identity: room.localParticipant.identity, canPublish: room.localParticipant.permissions?.canPublish };
    }, access);
    expect(connected).toEqual({ state: 'connected', identity: access.participantIdentity, canPublish: false });
    await vi.waitFor(async () => expect((await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0]?.connected).toBe(true), { timeout: 10_000 });
    const originalSid = (await owner.query('SELECT participant_sid FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0].participant_sid;
    const sessions = app.get(LoginSessionService);
    await sessions.logout(tenantId, credentials.token, credentials.csrfToken, 'http://localhost:5173');
    await app.get(MediaService).reconcileTenant(tenantId);
    await vi.waitFor(async () => expect(await page.evaluate(() => (window as any).mediaRoom.state)).toBe('disconnected'), { timeout: 10_000 });
    const renewal = await requestAccess(credentials, access.connectionId);
    expect(renewal.status).toBe(401);
    // Self-hosted LiveKit still accepts the old JWT. Its new join webhook must remove the revoked identity again.
    await page.evaluate(async value => {
      const room = new (window as any).LivekitClient.Room();
      (window as any).mediaRoom = room;
      try { await room.connect(value.serverUrl, value.token); } catch {}
    }, access);
    await vi.waitFor(async () => {
      const current = (await owner.query('SELECT participant_sid,revoked_at FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0];
      expect(current.participant_sid).not.toBe(originalSid);
      expect(current.revoked_at).toBeInstanceOf(Date);
      expect(await page.evaluate(() => (window as any).mediaRoom.state)).toBe('disconnected');
    }, { timeout: 10_000 });
  } finally { await page.close(); }
}, 30_000);

it('removes a revoked live participant after a lost join webhook without disturbing another tenant', async () => {
  const credentials = await login();
  const foreignCredentials = await login('peer', otherTenantId);
  const dropped = vi.spyOn(app.get(MediaService), 'webhook').mockResolvedValue(undefined);
  const pages = [await browser.newPage(), await browser.newPage()];
  try {
    const access = await grant(credentials);
    const foreignResponse = await requestAccess(foreignCredentials, randomUUID(), otherTenantId);
    expect(foreignResponse.status).toBe(201);
    const foreign = await foreignResponse.json();
    for (const [index, value] of [access, foreign].entries()) {
      await pages[index]!.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
      await pages[index]!.evaluate(async value => {
        const room = new (window as any).LivekitClient.Room();
        (window as any).mediaRoom = room;
        await room.connect(value.serverUrl, value.token);
      }, value);
    }
    await vi.waitFor(() => {
      const joined = dropped.mock.calls.map(([body]) => JSON.parse(body.toString())).filter(event => event.event === 'participant_joined');
      expect(joined.some(event => event.participant?.identity === access.participantIdentity)).toBe(true);
      expect(joined.some(event => event.participant?.identity === foreign.participantIdentity)).toBe(true);
    }, { timeout: 10_000 });
    await owner.query("UPDATE pulse.media_connections SET issued_at=now()-interval '2 minutes' WHERE id=ANY($1)", [[access.connectionId, foreign.connectionId]]);
    const records = await owner.query('SELECT connected FROM pulse.media_connections WHERE id=ANY($1)', [[access.connectionId, foreign.connectionId]]);
    expect(records.rows.every(record => record.connected === false)).toBe(true);
    await app.get(LoginSessionService).logout(tenantId, credentials.token, credentials.csrfToken, 'http://localhost:5173');
    await app.get(MediaService).reconcileTenant(tenantId);
    await vi.waitFor(async () => expect(await pages[0]!.evaluate(() => (window as any).mediaRoom.state)).toBe('disconnected'), { timeout: 10_000 });
    expect(await pages[1]!.evaluate(() => (window as any).mediaRoom.state)).toBe('connected');
  } finally {
    dropped.mockRestore();
    await Promise.all(pages.map(page => page.close()));
  }
}, 30_000);

it('recovers authorized presence after a lost join so staff can request publishing normally', async () => {
  const credentials = await login('teacher');
  const dropped = vi.spyOn(app.get(MediaService), 'webhook').mockResolvedValue(undefined);
  const access = await grant(credentials);
  const page = await openMedia(access);
  try {
    await app.get(MediaService).reconcileTenant(tenantId);
    const record = (await owner.query('SELECT connected,participant_sid,room_sid FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0];
    expect(record.connected).toBe(true);
    const participant = await app.get(MediaControl).rooms.getParticipant(access.roomName, access.participantIdentity);
    expect(record.participant_sid).toBe(participant.sid);
    expect(record.room_sid).toBe((await app.get(MediaControl).rooms.listRooms([access.roomName]))[0]!.sid);
    await owner.query("UPDATE pulse.meeting_sessions SET status='live' WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]);
    const stage = await fetch(`${apiUrl}/api/tenants/${tenantId}/sessions/${sessionId}/media/${access.connectionId}/stage`, {
      method: 'POST', headers: { cookie: credentials.cookie, origin: 'http://localhost:5173', 'x-csrf-token': credentials.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }),
    });
    expect(stage.status).toBe(201);
  } finally {
    await owner.query('DELETE FROM pulse.stage_slots WHERE tenant_id=$1 AND connection_id=$2', [tenantId, access.connectionId]);
    await owner.query("UPDATE pulse.meeting_sessions SET status='lobby' WHERE tenant_id=$1 AND id=$2", [tenantId, sessionId]);
    dropped.mockRestore();
    await page.close();
  }
});

it('clears stale presence after a lost departure webhook', async () => {
  const access = await grant();
  const page = await openMedia(access);
  let dropped: { mockRestore(): void } | undefined;
  try {
    await vi.waitFor(async () => expect((await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0].connected).toBe(true));
    dropped = vi.spyOn(app.get(MediaService), 'webhook').mockResolvedValue(undefined);
    await page.evaluate(() => (window as any).mediaRoom.disconnect());
    await vi.waitFor(async () => expect((await app.get(MediaControl).rooms.listParticipants(access.roomName)).some(participant => participant.identity === access.participantIdentity)).toBe(false));
    await app.get(MediaService).reconcileTenant(tenantId);
    expect((await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0].connected).toBe(false);
  } finally { dropped?.mockRestore(); await page.close(); }
});

it('does not resurrect a participant when a departure webhook overtakes the inventory snapshot', async () => {
  const access = await grant();
  const page = await openMedia(access);
  const rooms = app.get(MediaControl).rooms;
  const list = rooms.listParticipants.bind(rooms);
  let intercepted = false;
  const snapshot = vi.spyOn(rooms, 'listParticipants').mockImplementation(async room => {
    const participants = await list(room);
    if (room === access.roomName && !intercepted) {
      intercepted = true;
      expect(participants.some(participant => participant.identity === access.participantIdentity)).toBe(true);
      await page.evaluate(() => (window as any).mediaRoom.disconnect());
      await vi.waitFor(async () => expect((await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0].connected).toBe(false));
    }
    return participants;
  });
  try {
    await vi.waitFor(async () => expect((await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0].connected).toBe(true));
    await app.get(MediaService).reconcileTenant(tenantId);
    expect(intercepted).toBe(true);
    expect((await owner.query('SELECT connected FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId])).rows[0].connected).toBe(false);
  } finally { snapshot.mockRestore(); await page.close(); }
});

it('evicts a live SFU participant whose binding is missing after database recovery', async () => {
  const access = await grant();
  const page = await openMedia(access);
  const dropped = vi.spyOn(app.get(MediaService), 'webhook').mockResolvedValue(undefined);
  try {
    await owner.query('DELETE FROM pulse.media_connections WHERE tenant_id=$1 AND id=$2', [tenantId, access.connectionId]);
    await app.get(MediaService).reconcileTenant(tenantId);
    await vi.waitFor(async () => expect(await page.evaluate(() => (window as any).mediaRoom.state)).toBe('disconnected'), { timeout: 10_000 });
  } finally { dropped.mockRestore(); await page.close(); }
});

it('removes more than one queue batch after an institution is disabled', async () => {
  const dropped = vi.spyOn(app.get(MediaService), 'webhook').mockResolvedValue(undefined);
  const access = [];
  for (let index = 0; index < 31; index++) access.push(await grant());
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
    await page.evaluate(async grants => {
      const rooms = grants.map(() => new (window as any).LivekitClient.Room());
      (window as any).bulkRooms = rooms;
      for (let offset = 0; offset < grants.length; offset += 4) await Promise.all(grants.slice(offset, offset + 4).map((grant, index) => rooms[offset + index].connect(grant.serverUrl, grant.token)));
    }, access);
    const identities = new Set(access.map(grant => grant.participantIdentity));
    expect((await app.get(MediaControl).rooms.listParticipants(access[0].roomName)).filter(participant => identities.has(participant.identity))).toHaveLength(31);
    await owner.query('UPDATE pulse.tenants SET enabled=false WHERE id=$1', [tenantId]);
    await app.get(MediaService).reconcileTenant(tenantId);
    expect((await app.get(MediaControl).rooms.listParticipants(access[0].roomName)).filter(participant => identities.has(participant.identity))).toHaveLength(0);
  } finally {
    await owner.query('UPDATE pulse.tenants SET enabled=true WHERE id=$1', [tenantId]);
    dropped.mockRestore();
    await page.close();
  }
}, 60_000);

it('establishes a real browser media transport using only the self-hosted TURN relay', async () => {
  const access = await grant();
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
    const selected = await page.evaluate(async value => {
      const connections: RTCPeerConnection[] = [];
      const Original = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Original {
        constructor(configuration?: RTCConfiguration) { super({ ...configuration, iceTransportPolicy: 'relay' }); connections.push(this); }
        setConfiguration(configuration: RTCConfiguration) { return super.setConfiguration({ ...configuration, iceTransportPolicy: 'relay' }); }
      };
      const room = new (window as any).LivekitClient.Room();
      (window as any).mediaRoom = room;
      await room.connect(value.serverUrl, value.token, { maxRetries: 0, peerConnectionTimeout: 20_000 });
      const types: string[] = [];
      for (const connection of connections) {
        const stats = await connection.getStats();
        for (const transport of stats.values()) {
          if (transport.type !== 'transport' || !transport.selectedCandidatePairId) continue;
          const pair = stats.get(transport.selectedCandidatePairId);
          types.push(stats.get(pair.localCandidateId).candidateType);
        }
      }
      return types;
    }, access);
    expect(selected.length).toBeGreaterThan(0);
    expect(selected.every(type => type === 'relay')).toBe(true);
  } finally { await page.close(); }
}, 30_000);

it('returns a correlated dependency error when the self-hosted media server is down', async () => {
  await native.close();
  try {
    const response = await requestAccess(await login());
    expect(response.status).toBe(503);
    const error = await response.json();
    expect(error.error.code).toBe('MEDIA_UNAVAILABLE');
    expect(error.error.traceId).toBe(response.headers.get('x-trace-id'));
  } finally { native = await startLiveKit({ port, apiKey, apiSecret, webhookUrl: `${apiUrl}/api/media/webhook` }); }
});
