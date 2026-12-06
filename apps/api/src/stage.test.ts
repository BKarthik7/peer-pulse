import { afterAll, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { chromium, type Browser, type Page } from '@playwright/test';
import { TrackSource } from 'livekit-server-sdk';
import type { INestApplication } from '@nestjs/common';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';
import { MediaControl, mediaIdentity, mediaRoomName } from './media-control.js';
import { MediaCapabilitiesWorker } from './media-capabilities.worker.js';
import { freePort, startLiveKit } from '../../../tests/livekit-server.js';

const tenantId = randomUUID();
const classId = randomUUID();
const projectId = randomUUID();
const sessionId = randomUUID();
const users = { teacher: randomUUID(), viewer: randomUUID(), outsider: randomUUID(), unassigned: randomUUID() };
type User = keyof typeof users;
const connectionIds = Array.from({ length: 13 }, () => randomUUID());
const apps: INestApplication[] = [];
const urls: string[] = [];
let owner: Pool;
let browser: Browser;
let page: Page;
let native: Awaited<ReturnType<typeof startLiveKit>>;
let teacher: Awaited<ReturnType<typeof login>>;
let viewer: Awaited<ReturnType<typeof login>>;
let viewerConnection: string;

beforeAll(async () => {
  owner = new Pool({ connectionString: inject('databaseUrl') });
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Stage','https://stage.test','peerpulse')", [tenantId, `stage-${tenantId}`]);
  for (const [user, id] of Object.entries(users)) {
    await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://stage.test',$2,$3)", [id, id, user]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, ['teacher', 'unassigned'].includes(user) ? 'teacher' : 'peer']);
  }
  await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Stage','2026',$3)", [tenantId, classId, users.teacher]);
  await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.teacher]);
  await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.viewer]);
  await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Stage project',4,$4)", [tenantId, projectId, classId, users.teacher]);
  await owner.query("INSERT INTO pulse.meeting_sessions(tenant_id,id,project_id,title,status,created_by) VALUES($1,$2,$3,'Stage meeting','live',$4)", [tenantId, sessionId, projectId, users.teacher]);
  const port = await freePort();
  const apiKey = 'stage-' + randomUUID();
  const apiSecret = randomBytes(40).toString('base64url');
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  vi.stubEnv('LIVEKIT_URL', `http://127.0.0.1:${port}`);
  vi.stubEnv('LIVEKIT_PUBLIC_URL', `ws://127.0.0.1:${port}`);
  vi.stubEnv('LIVEKIT_API_KEY', apiKey);
  vi.stubEnv('LIVEKIT_API_SECRET', apiSecret);
  for (let index = 0; index < 2; index++) {
    const app = await createApplication(true);
    await app.listen(0, '127.0.0.1');
    apps.push(app);
    urls.push(await app.getUrl());
  }
  native = await startLiveKit({ port, apiKey, apiSecret, webhookUrl: `${urls[0]}/api/media/webhook` });
  teacher = await login('teacher');
  viewer = await login('viewer');
  viewerConnection = randomUUID();
  const grants = [];
  for (const id of connectionIds) {
    const response = await request('access', teacher, { connectionId: id });
    expect(response.status).toBe(201);
    grants.push(await response.json());
  }
  const audience = await request('access', viewer, { connectionId: viewerConnection });
  expect(audience.status).toBe(201);
  grants.push(await audience.json());
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
  page = await browser.newPage();
  await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
  await page.evaluate(async values => {
    (window as any).stageRooms = [];
    for (let offset = 0; offset < values.length; offset += 3) await Promise.all(values.slice(offset, offset + 3).map(async value => {
      const room = new (window as any).LivekitClient.Room();
      (window as any).stageRooms.push(room);
      await room.connect(value.serverUrl, value.token);
    }));
  }, grants);
}, 30_000);

beforeEach(async () => {
  await owner.query('DELETE FROM pulse.stage_slots WHERE tenant_id=$1', [tenantId]);
  await owner.query('UPDATE pulse.media_connections SET screen_requested=false WHERE tenant_id=$1', [tenantId]);
  await apps[0]!.get(MediaCapabilitiesWorker).runTenant(tenantId);
});

afterAll(async () => {
  await browser?.close();
  await native?.close();
  await Promise.all(apps.map(app => app.close()));
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(users)]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function login(user: User) {
  const sessions = apps[0]!.get(LoginSessionService);
  const result = await sessions.create({ tenantId, userId: users[user], role: ['teacher', 'unassigned'].includes(user) ? 'teacher' : 'peer', displayName: user });
  return { ...result, cookie: `${sessions.cookieName(tenantId)}=${result.token}` };
}

async function request(path: string, credentials = teacher, body?: unknown, server = 0) {
  return fetch(`${urls[server]}/api/tenants/${tenantId}/sessions/${sessionId}/media/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: credentials.cookie, origin: 'http://localhost:5173', 'x-csrf-token': credentials.csrfToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function stage(index: number, enabled = true) {
  const response = await request(`${connectionIds[index]}/stage`, teacher, { enabled });
  expect(response.status).toBe(201);
  return response.json();
}
async function participants() { return apps[0]!.get(MediaControl).rooms.listParticipants(mediaRoomName(tenantId, sessionId)); }

it('enforces twelve actual SFU publishers and serializes the final-slot race across API pods', async () => {
  for (let index = 0; index < 11; index++) await stage(index);
  const race = await Promise.all([11, 12].map((index, server) => request(`${connectionIds[index]}/stage`, teacher, { enabled: true }, server)));
  expect(race.map(response => response.status).sort()).toEqual([201, 409]);
  expect((await participants()).filter(participant => participant.permission?.canPublish)).toHaveLength(12);
  expect((await owner.query('SELECT connection_id FROM pulse.stage_slots WHERE tenant_id=$1 AND session_id=$2', [tenantId, sessionId])).rowCount).toBe(12);
  await expect(owner.query("INSERT INTO pulse.stage_slots(tenant_id,session_id,slot,connection_id,expires_at,granted_by) VALUES($1,$2,13,$3,clock_timestamp()+interval '20 seconds',$4)", [tenantId, sessionId, connectionIds[12], users.teacher])).rejects.toMatchObject({ code: '23514' });
});

it('hands screen ownership between stage participants while preserving camera and microphone permissions', async () => {
  await stage(0);
  await stage(1);
  expect((await request(`${connectionIds[0]}/screen`, teacher, { enabled: true })).status).toBe(201);
  expect((await request('screen-owner', teacher, { connectionId: connectionIds[1] }, 1)).status).toBe(201);
  const current = await participants();
  const first = current.find(participant => participant.identity === mediaIdentity(connectionIds[0]!))!;
  const second = current.find(participant => participant.identity === mediaIdentity(connectionIds[1]!))!;
  expect(first.permission?.canPublishSources.sort()).toEqual([TrackSource.CAMERA, TrackSource.MICROPHONE].sort());
  expect(second.permission?.canPublishSources).toEqual(expect.arrayContaining([TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]));
  expect(current.filter(participant => participant.permission?.canPublishSources.includes(TrackSource.SCREEN_SHARE))).toHaveLength(1);
  expect((await request(`stage/${connectionIds[1]}`, teacher, { enabled: false }, 1)).status).toBe(201);
  const demoted = (await participants()).find(participant => participant.identity === second.identity)!;
  expect(demoted.permission?.canPublish).toBe(false);
  const state = await (await request('state')).json();
  expect(state.participants).toHaveLength(1);
  expect(state.screenOwnerConnectionId).toBeNull();
});

it('renews a bound lease without revision noise and revokes expired leases before allowing a fresh claim', async () => {
  const initial = await stage(0);
  const connectionId = connectionIds[0]!;
  expect((await request(`${connectionId}/heartbeat`, teacher, { leaseId: randomUUID() })).status).toBe(409);
  expect((await request(`${connectionId}/heartbeat`, viewer, { leaseId: initial.leaseId })).status).toBe(404);
  expect((await request(`${connectionId}/heartbeat`, teacher, { leaseId: initial.leaseId })).status).toBe(201);
  expect((await (await request('state')).json()).revision).toBe(initial.revision);
  await owner.query("UPDATE pulse.stage_slots SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1", [tenantId]);
  await apps[1]!.get(MediaCapabilitiesWorker).runTenant(tenantId);
  expect((await participants()).find(participant => participant.identity === mediaIdentity(connectionId))!.permission?.canPublish).toBe(false);
  expect((await request(`${connectionId}/heartbeat`, teacher, { leaseId: initial.leaseId })).status).toBe(409);
  const fresh = await stage(0);
  expect(fresh.leaseId).not.toBe(initial.leaseId);
});

it('denies audience promotion, foreign bindings, unassigned hosts, and client-forged fields', async () => {
  expect((await request(`${viewerConnection}/stage`, viewer, { enabled: true })).status).toBe(403);
  expect((await request(`${connectionIds[0]}/stage`, viewer, { enabled: true })).status).toBe(404);
  expect((await request(`stage/${connectionIds[0]}`, await login('unassigned'), { enabled: true })).status).toBe(404);
  expect((await request(`stage/${connectionIds[0]}`, viewer, { enabled: true })).status).toBe(403);
  expect((await request(`${connectionIds[0]}/stage`, teacher, { enabled: true, role: 'admin' })).status).toBe(400);
  expect((await request('state', await login('outsider'))).status).toBe(404);
});

it('rolls back a desired stage change if SFU permission delivery fails', async () => {
  const initial = await stage(0);
  const synchronization = vi.spyOn(apps[0]!.get(MediaControl), 'synchronize').mockRejectedValueOnce(new Error('deliberate media failure'));
  try { expect((await request(`${connectionIds[1]}/stage`, teacher, { enabled: true })).status).toBe(503); }
  finally { synchronization.mockRestore(); }
  const state = await (await request('state')).json();
  expect(state.revision).toBe(initial.revision);
  expect(state.participants.map((participant: { connectionId: string }) => participant.connectionId)).toEqual([connectionIds[0]]);
});

it('reconciles permissions left in the SFU when an audit failure rolls back the database commit', async () => {
  await stage(0);
  await owner.query(`CREATE FUNCTION pulse.reject_stage_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.subject_id='${sessionId}'::uuid AND NEW.event='media.capabilities_changed' THEN RAISE EXCEPTION 'deliberate stage audit failure'; END IF; RETURN NEW; END $$`);
  await owner.query('CREATE TRIGGER reject_stage_audit_fixture BEFORE INSERT ON pulse.audit_events FOR EACH ROW EXECUTE FUNCTION pulse.reject_stage_audit_fixture()');
  try { expect((await request(`${connectionIds[1]}/stage`, teacher, { enabled: true })).status).toBe(500); }
  finally {
    await owner.query('DROP TRIGGER reject_stage_audit_fixture ON pulse.audit_events');
    await owner.query('DROP FUNCTION pulse.reject_stage_audit_fixture()');
  }
  expect((await participants()).filter(participant => participant.permission?.canPublish)).toHaveLength(2);
  await apps[1]!.get(MediaCapabilitiesWorker).runTenant(tenantId);
  expect((await participants()).filter(participant => participant.permission?.canPublish)).toHaveLength(1);
  const state = await (await request('state')).json();
  expect(state.participants.map((participant: { connectionId: string }) => participant.connectionId)).toEqual([connectionIds[0]]);
});

it('rejects screen resume after host withdrawal while keeping the camera lease valid', async () => {
  await stage(0);
  const screen = await (await request(`${connectionIds[0]}/screen`, teacher, { enabled: true })).json();
  expect((await request('screen-owner', teacher, { connectionId: null })).status).toBe(201);
  expect((await request(`${connectionIds[0]}/screen/resume`, teacher, { leaseId: screen.leaseId })).status).toBe(409);
  expect((await request(`${connectionIds[0]}/heartbeat`, teacher, { leaseId: screen.leaseId, screen: true })).status).toBe(409);
  expect((await request(`${connectionIds[0]}/heartbeat`, teacher, { leaseId: screen.leaseId })).status).toBe(201);
  const current = (await participants()).find(participant => participant.identity === mediaIdentity(connectionIds[0]!))!;
  expect(current.permission?.canPublishSources.sort()).toEqual([TrackSource.CAMERA, TrackSource.MICROPHONE].sort());
});

it('revokes current publishing after an authorization version changes even if no event was delivered', async () => {
  await stage(0);
  await owner.query('UPDATE pulse.memberships SET authorization_version=authorization_version+1 WHERE tenant_id=$1 AND user_id=$2', [tenantId, users.teacher]);
  await apps[1]!.get(MediaCapabilitiesWorker).runTenant(tenantId);
  expect((await participants()).filter(participant => participant.permission?.canPublish)).toHaveLength(0);
  expect((await (await request('state')).json()).participants).toEqual([]);
  expect((await request(`${connectionIds[0]}/stage`, teacher, { enabled: true })).status).toBe(403);
});
