import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { chromium, type Browser, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import type { INestApplication } from '@nestjs/common';
import { createApplication } from './application.js';
import { LoginSessionService } from './login-session.service.js';
import { MediaCapabilitiesWorker } from './media-capabilities.worker.js';
import { MediaControl, mediaRoomName } from './media-control.js';
import { freePort, startLiveKit } from '../../../tests/livekit-server.js';

const tenantId = randomUUID();
const classId = randomUUID();
const projectId = randomUUID();
const sessionId = randomUUID();
const teamId = randomUUID();
const roundId = randomUUID();
const users = { teacher: randomUUID(), presenter: randomUUID(), viewer: randomUUID() };
type User = keyof typeof users;
const browsers: Browser[] = [];
const pages: Page[] = [];
let owner: Pool;
let app: INestApplication;
let vite: ViteDevServer;
let native: Awaited<ReturnType<typeof startLiveKit>>;
let webUrl: string;

beforeAll(async () => {
  owner = new Pool({ connectionString: inject('databaseUrl') });
  await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Screens','https://screens.test','peerpulse')", [tenantId, `screens-${tenantId}`]);
  for (const [user, id] of Object.entries(users)) {
    await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,'https://screens.test',$2,$3)", [id, id, user]);
    await owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, user === 'teacher' ? 'teacher' : 'peer']);
  }
  await owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Screens','2026',$3)", [tenantId, classId, users.teacher]);
  await owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users.teacher]);
  for (const user of ['presenter', 'viewer'] as const) await owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, classId, users[user]]);
  await owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Screen project',4,$4)", [tenantId, projectId, classId, users.teacher]);
  await owner.query("INSERT INTO pulse.teams(tenant_id,project_id,id,name,creation_hash,created_by) VALUES($1,$2,$3,'Presenting team','fixture',$4)", [tenantId, projectId, teamId, users.teacher]);
  await owner.query('INSERT INTO pulse.team_members(tenant_id,project_id,class_id,team_id,user_id) VALUES($1,$2,$3,$4,$5)', [tenantId, projectId, classId, teamId, users.presenter]);
  await owner.query("INSERT INTO pulse.meeting_sessions(tenant_id,id,project_id,title,status,created_by) VALUES($1,$2,$3,'Screen meeting','live',$4)", [tenantId, sessionId, projectId, users.teacher]);
  await owner.query("INSERT INTO pulse.presentation_rounds(tenant_id,id,session_id,project_id,team_id,position,status,presentation_seconds,evaluation_seconds,started_at,presentation_deadline,presenter_ids,eligible_peer_ids) VALUES($1,$2,$3,$4,$5,1,'presenting',3600,30,clock_timestamp(),clock_timestamp()+interval '1 hour',$6,$7)", [tenantId, roundId, sessionId, projectId, teamId, JSON.stringify([users.presenter]), JSON.stringify([users.viewer])]);
  const apiPort = await freePort();
  const webPort = await freePort();
  const mediaPort = await freePort();
  const apiKey = `screens-${randomUUID()}`;
  const apiSecret = randomBytes(40).toString('base64url');
  webUrl = `http://127.0.0.1:${webPort}`;
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  vi.stubEnv('PUBLIC_URL', webUrl);
  vi.stubEnv('LIVEKIT_URL', `http://127.0.0.1:${mediaPort}`);
  vi.stubEnv('LIVEKIT_PUBLIC_URL', `ws://127.0.0.1:${mediaPort}`);
  vi.stubEnv('LIVEKIT_API_KEY', apiKey);
  vi.stubEnv('LIVEKIT_API_SECRET', apiSecret);
  app = await createApplication(true);
  await app.listen(apiPort, '127.0.0.1');
  native = await startLiveKit({ port: mediaPort, apiKey, apiSecret, webhookUrl: `http://127.0.0.1:${apiPort}/api/media/webhook` });
  vite = await createServer({ configFile: false, root: process.cwd(), logLevel: 'error', optimizeDeps: { noDiscovery: true, include: ['livekit-client'] }, server: { host: '127.0.0.1', port: webPort, strictPort: true, proxy: { '/api': `http://127.0.0.1:${apiPort}` } } });
  await vite.listen();
  for (let index = 0; index < 3; index++) browsers.push(await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--auto-accept-this-tab-capture', '--enable-usermedia-screen-capturing'] }));
});

beforeEach(async () => {
  await owner.query("UPDATE pulse.presentation_rounds SET status='presenting',completed_at=NULL WHERE tenant_id=$1 AND id=$2", [tenantId, roundId]);
});

afterEach(async () => {
  await Promise.all(pages.splice(0).map(async page => {
    try { await page.evaluate(async () => { await (window as any).fixture?.screen.dispose(); (window as any).fixture?.remote.dispose(); await (window as any).fixture?.room.disconnect(); }); } catch {}
    await page.context().close();
  }));
  await app.get(MediaCapabilitiesWorker).runOnce();
});

afterAll(async () => {
  await Promise.all(browsers.map(browser => browser.close()));
  await vite?.close();
  await native?.close();
  await app?.close();
  await owner?.query('DELETE FROM pulse.classes WHERE tenant_id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.tenants WHERE id=$1', [tenantId]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(users)]);
  await owner?.end();
  vi.unstubAllEnvs();
});

async function join(user: User, browserIndex: number) {
  const sessions = app.get(LoginSessionService);
  const login = await sessions.create({ tenantId, userId: users[user], role: user === 'teacher' ? 'teacher' : 'peer', displayName: user });
  const context = await browsers[browserIndex]!.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addCookies([{ name: sessions.cookieName(tenantId), value: login.token, url: webUrl, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  pages.push(page);
  await page.addInitScript(() => {
    const capture = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    Object.assign(window, { captures: [] });
    navigator.mediaDevices.getDisplayMedia = async options => {
      const stream = await capture(options);
      (window as any).captures.push(stream);
      return stream;
    };
  });
  await page.goto(`${webUrl}/tests/fixtures/screen-room.html?tenantId=${tenantId}&sessionId=${sessionId}`);
  await page.waitForFunction(() => document.body.dataset.ready === 'true' || document.body.dataset.ready === 'error');
  expect(await page.locator('body').getAttribute('data-ready'), await page.locator('#status').textContent() ?? '').toBe('true');
  return page;
}

async function waitState(page: Page, state: string) {
  await page.waitForFunction(value => document.body.dataset.state === value, state, { timeout: 15_000 });
}

async function color(page: Page, expected: 'red' | 'blue') {
  await page.waitForFunction(value => {
    const video = document.querySelector<HTMLVideoElement>('#screen')!;
    if (video.readyState < 2 || !video.videoWidth) return false;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(video, video.videoWidth / 2, video.videoHeight / 2, 1, 1, 0, 0, 1, 1);
    const pixel = context.getImageData(0, 0, 1, 1).data;
    return value === 'red' ? pixel[0]! > 150 && pixel[2]! < 100 : pixel[2]! > 150 && pixel[0]! < 100;
  }, expected, { timeout: 15_000 });
}

it('publishes a real captured tab to a separately authenticated browser and stops capture and playback', async () => {
  const source = await join('teacher', 0);
  const viewer = await join('viewer', 1);
  await source.click('#share');
  await waitState(source, 'sharing');
  await color(viewer, 'red');
  await source.evaluate(() => { document.body.style.background = 'rgb(30,50,220)'; });
  await color(viewer, 'blue');
  await source.click('#stop');
  await waitState(source, 'idle');
  expect(await source.evaluate(() => (window as any).captures.every((stream: MediaStream) => stream.getTracks().every(track => track.readyState === 'ended')))).toBe(true);
  await viewer.waitForFunction(() => document.querySelector<HTMLVideoElement>('#screen')!.srcObject === null);
  expect((await owner.query('SELECT id FROM pulse.media_connections WHERE tenant_id=$1 AND screen_requested', [tenantId])).rowCount).toBe(0);
}, 30_000);

it('lets the active peer presenter publish while an audience member is denied and its capture stops', async () => {
  const source = await join('presenter', 0);
  const viewer = await join('viewer', 1);
  await viewer.click('#share');
  await waitState(viewer, 'error');
  expect(await viewer.locator('#status').textContent()).toContain('active presenting team');
  expect(await viewer.evaluate(() => (window as any).captures.every((stream: MediaStream) => stream.getTracks().every(track => track.readyState === 'ended')))).toBe(true);
  await source.click('#share');
  await waitState(source, 'sharing');
  await color(viewer, 'red');
}, 30_000);

it('keeps one screen publisher and supports stopping before another presenter starts', async () => {
  const teacher = await join('teacher', 0);
  const viewer = await join('viewer', 1);
  const presenter = await join('presenter', 2);
  await teacher.click('#share');
  await waitState(teacher, 'sharing');
  await presenter.click('#share');
  await waitState(presenter, 'error');
  expect(await presenter.locator('#status').textContent()).toContain('Another participant');
  await color(viewer, 'red');
  await teacher.click('#stop');
  await waitState(teacher, 'idle');
  await presenter.evaluate(() => { document.body.style.background = 'rgb(30,50,220)'; });
  await presenter.click('#share');
  await waitState(presenter, 'sharing');
  await color(viewer, 'blue');
  const participants = await app.get(MediaControl).rooms.listParticipants(mediaRoomName(tenantId, sessionId));
  expect(participants.filter(participant => participant.permission?.canPublish)).toHaveLength(1);
}, 40_000);

it('shows capture cancellation without requesting server publishing permission', async () => {
  const source = await join('teacher', 0);
  let requests = 0;
  source.on('request', request => { if (request.url().endsWith('/screen')) requests++; });
  await source.evaluate(() => { navigator.mediaDevices.getDisplayMedia = () => Promise.reject(new DOMException('denied by browser fixture', 'NotAllowedError')); });
  await source.click('#share');
  await waitState(source, 'error');
  expect(await source.locator('#status').textContent()).toContain('cancelled or blocked');
  expect(requests).toBe(0);
});

it('stops capture and remote playback when the presenting round completes', async () => {
  const source = await join('presenter', 0);
  const viewer = await join('viewer', 1);
  await source.click('#share');
  await waitState(source, 'sharing');
  await color(viewer, 'red');
  await owner.query("UPDATE pulse.presentation_rounds SET status='completed',completed_at=clock_timestamp() WHERE tenant_id=$1 AND id=$2", [tenantId, roundId]);
  await app.get(MediaCapabilitiesWorker).runOnce();
  await waitState(source, 'error');
  expect(await source.locator('#status').textContent()).toContain('publishing permission changed');
  expect(await source.evaluate(() => (window as any).captures.every((stream: MediaStream) => stream.getTracks().every(track => track.readyState === 'ended')))).toBe(true);
  await viewer.waitForFunction(() => document.querySelector<HTMLVideoElement>('#screen')!.srcObject === null);
}, 30_000);

it('stops captured tracks and displays the server error reference when permission delivery fails', async () => {
  const source = await join('teacher', 0);
  const errorId = randomUUID();
  await source.route('**/media/*/screen', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'MEDIA_UNAVAILABLE', message: 'Screen sharing is temporarily unavailable. Try again.', errorId, traceId: 'a'.repeat(32) } }) }));
  await source.click('#share');
  await waitState(source, 'error');
  expect(await source.locator('#status').textContent()).toContain('temporarily unavailable');
  expect(await source.locator('#status').textContent()).toContain(errorId);
  expect(await source.evaluate(() => (window as any).captures.every((stream: MediaStream) => stream.getTracks().every(track => track.readyState === 'ended')))).toBe(true);
});

it('renews an active publishing lease and stops capture when renewal fails', async () => {
  const source = await join('teacher', 0);
  const viewer = await join('viewer', 1);
  await source.click('#share');
  await waitState(source, 'sharing');
  await color(viewer, 'red');
  const initial = (await owner.query('SELECT expires_at FROM pulse.stage_slots WHERE tenant_id=$1', [tenantId])).rows[0].expires_at;
  await vi.waitFor(async () => {
    const current = (await owner.query('SELECT expires_at FROM pulse.stage_slots WHERE tenant_id=$1', [tenantId])).rows[0]?.expires_at;
    expect(current?.getTime()).toBeGreaterThan(initial.getTime());
  }, { timeout: 7000 });
  await source.route('**/media/*/heartbeat', route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: 'Sign in again.', errorId: randomUUID(), traceId: 'a'.repeat(32) } }) }));
  await waitState(source, 'error');
  expect(await source.locator('#status').textContent()).toContain('publishing permission ended');
  expect(await source.evaluate(() => (window as any).captures.every((stream: MediaStream) => stream.getTracks().every(track => track.readyState === 'ended')))).toBe(true);
  await viewer.waitForFunction(() => document.querySelector<HTMLVideoElement>('#screen')!.srcObject === null);
}, 30_000);
