import { afterAll, afterEach, beforeAll, expect, inject, it, vi } from 'vitest';
import { chromium, firefox, webkit, expect as browserExpect, type Browser, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { EvaluationFixture } from '../../../tests/evaluation-fixture.js';
import { freePort, startLiveKit } from '../../../tests/livekit-server.js';
import { LoginSessionService } from './login-session.service.js';
import { OutboxWorker } from './outbox.worker.js';
import { MediaCapabilitiesWorker } from './media-capabilities.worker.js';
import { MediaWorker } from './media.worker.js';

let fixture: EvaluationFixture;
let vite: ViteDevServer;
let native: Awaited<ReturnType<typeof startLiveKit>>;
let webUrl: string;
let tick: Promise<void> | undefined;
let timer: ReturnType<typeof setInterval>;
const browsers: Browser[] = [];
const pages: Page[] = [];
const errors: string[] = [];
const browserEngine = process.env.WORKSPACE_BROWSER ?? 'chromium';
if (!['chromium', 'firefox', 'webkit'].includes(browserEngine)) throw new Error('Unsupported workspace test browser');
const browserType = browserEngine === 'firefox' ? firefox : browserEngine === 'webkit' ? webkit : chromium;

beforeAll(async () => {
  const webPort = await freePort();
  const mediaPort = await freePort();
  webUrl = `http://127.0.0.1:${webPort}`;
  const apiKey = `ui-${randomUUID()}`;
  const apiSecret = randomBytes(40).toString('base64url');
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  vi.stubEnv('REDIS_URL', inject('redisUrl'));
  vi.stubEnv('PUBLIC_URL', webUrl);
  vi.stubEnv('REALTIME_ENABLED', 'true');
  vi.stubEnv('LIVEKIT_URL', `http://127.0.0.1:${mediaPort}`);
  vi.stubEnv('LIVEKIT_PUBLIC_URL', `ws://127.0.0.1:${mediaPort}`);
  vi.stubEnv('LIVEKIT_API_KEY', apiKey);
  vi.stubEnv('LIVEKIT_API_SECRET', apiSecret);
  fixture = new EvaluationFixture(inject('databaseUrl'), webUrl);
  await fixture.start();
  const apiUrl = fixture.urls[0]!;
  native = await startLiveKit({
    port: mediaPort,
    apiKey,
    apiSecret,
    webhookUrl: `${apiUrl}/api/media/webhook`,
  });
  vite = await createServer({
    configFile: false,
    root: resolve('apps/web'),
    logLevel: 'error',
    optimizeDeps: {
      noDiscovery: true,
      include: [
        'react',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'livekit-client',
        'socket.io-client',
      ],
    },
    server: {
      host: '127.0.0.1',
      port: webPort,
      strictPort: true,
      proxy: { '/api': apiUrl, '/auth': apiUrl, '/live': { target: apiUrl, ws: true } },
    },
  });
  await vite.listen();
  for (let index = 0; index < 2; index++)
    browsers.push(
      await browserType.launch(browserEngine === 'chromium' ? {
        channel: 'chrome',
        headless: true,
        args: [
          '--no-sandbox',
          '--auto-accept-this-tab-capture',
          '--enable-usermedia-screen-capturing',
          '--use-fake-device-for-media-stream',
        ],
      } : browserEngine === 'firefox' ? { headless: true, firefoxUserPrefs: { 'media.peerconnection.ice.loopback': true, 'media.peerconnection.ice.obfuscate_host_addresses': false } } : { headless: true }),
    );
  timer = setInterval(() => {
    if (tick) return;
    tick = (async () => {
      await fixture.apps[0]!.get(OutboxWorker).runTenant(fixture.tenantId);
      await fixture.apps[0]!.get(MediaCapabilitiesWorker).runTenant(fixture.tenantId);
      await fixture.apps[0]!.get(MediaWorker).runTenant(fixture.tenantId);
    })().finally(() => {
      tick = undefined;
    });
  }, 250);
});

afterEach(async () => {
  await mkdir('.local/ui', { recursive: true });
  await Promise.all(
    pages.map((page, index) =>
      page.screenshot({ path: `.local/ui/last-${index}.png`, fullPage: true }).catch(() => {}),
    ),
  );
  const runtimeErrors = errors.splice(0);
  await Promise.all(pages.splice(0).map((page) => page.context().close()));
  // Browser shutdown can surface errors from LiveKit's stream cleanup after the
  // tested workflow has ended. Assert only errors raised while pages were active.
  errors.length = 0;
  expect(runtimeErrors).toEqual([]);
});
afterAll(async () => {
  clearInterval(timer);
  await tick;
  await Promise.all(browsers.map((browser) => browser.close()));
  await vite?.close();
  await native?.close();
  await fixture?.close();
  vi.unstubAllEnvs();
});

async function pageFor(user?: keyof EvaluationFixture['users'], browser = 0) {
  const context = await browsers[browser]!.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  if (browserEngine === 'chromium') await context.grantPermissions(['camera', 'microphone'], { origin: webUrl });
  if (user) {
    const service = fixture.apps[0]!.get(LoginSessionService);
    const login = await service.create({
      tenantId: fixture.tenantId,
      userId: fixture.users[user],
      role: fixture.role(user),
      displayName: user,
    });
    await context.addCookies([
      {
        name: service.cookieName(fixture.tenantId),
        value: login.token,
        url: webUrl,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
  }
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await page.addInitScript(() => {
    const screen = navigator.mediaDevices?.getDisplayMedia?.bind(navigator.mediaDevices);
    const devices = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    Object.assign(window, { capturedScreens: [], capturedDevices: [] });
    if (screen) navigator.mediaDevices.getDisplayMedia = async (options) => {
      const stream = await screen(options);
      (window as any).capturedScreens.push(stream);
      return stream;
    };
    if (devices) navigator.mediaDevices.getUserMedia = async (options) => {
      const stream = await devices(options);
      (window as any).capturedDevices.push(stream);
      return stream;
    };
  });
  pages.push(page);
  return page;
}
const home = () => `${webUrl}/t/evaluation-${fixture.tenantId}`;

it('finds an institution and routes anonymous users to its sign-in', async () => {
  const page = await pageFor();
  await page.goto(webUrl);
  const address = page.getByLabel('Institution address');
  await address.fill('bad address');
  expect(await address.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(false);
  await address.fill(`EVALUATION-${fixture.tenantId.toUpperCase()}`);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(home());
  await browserExpect(page.getByRole('link', { name: 'Sign in with institution' })).toHaveAttribute(
    'href',
    `/auth/evaluation-${fixture.tenantId}/start`,
  );
  expect(await page.getByRole('button', { name: 'Create class', exact: true }).count()).toBe(0);
  await mkdir('.local/ui', { recursive: true });
  await page.screenshot({ path: '.local/ui/institution.png', fullPage: true });
});

it('completes staff setup, presentation, peer evaluation and staff export', async () => {
  const teacher = await pageFor('teacher');
  await teacher.goto(home());
  await teacher.locator('summary').filter({ hasText: 'Create a class' }).click();
  await teacher.getByLabel('Class name', { exact: true }).fill('UI Systems');
  await teacher.getByLabel('Term', { exact: true }).fill('2026');
  await teacher.getByRole('button', { name: 'Create class', exact: true }).click();
  await teacher.waitForURL(/\/classes\/[a-f0-9-]+$/);
  await browserExpect(teacher.getByRole('heading', { name: 'UI Systems' })).toBeVisible();
  const classUrl = teacher.url();
  await teacher.reload();
  await browserExpect(teacher.getByRole('heading', { name: 'UI Systems' })).toBeVisible();
  expect(teacher.url()).toBe(classUrl);
  await teacher.getByRole('link', { name: 'Roster', exact: true }).click();
  await teacher.locator('summary').filter({ hasText: 'Import students from CSV' }).click();
  await teacher
    .getByLabel('Roster CSV', { exact: true })
    .fill(`subject,display_name\n${fixture.users.presenter},presenter\n${fixture.users.peer},peer`);
  await teacher.getByRole('button', { name: 'Preview import' }).click();
  await browserExpect(teacher.getByText('2 rows checked')).toBeVisible();
  await teacher.getByRole('button', { name: 'Import checked roster' }).click();
  await browserExpect(teacher.getByText('Imported 2 students.')).toBeVisible();
  await teacher.getByRole('link', { name: 'Projects', exact: true }).click();
  await teacher.locator('summary').filter({ hasText: 'Create a project' }).click();
  await teacher.getByLabel('Project title', { exact: true }).fill('UI Project');
  await teacher.getByRole('button', { name: 'Create project', exact: true }).click();
  await teacher.waitForURL(/\/projects\/[a-f0-9-]+$/);
  const projectUrl = teacher.url();
  await teacher.getByRole('link', { name: 'Teams', exact: true }).click();
  await teacher.goBack();
  expect(teacher.url()).toBe(projectUrl);
  await teacher.goForward();
  await teacher.getByLabel('Team name', { exact: true }).fill('UI presenters');
  await teacher.getByLabel('presenter', { exact: true }).check();
  await teacher.getByRole('button', { name: 'Create team', exact: true }).click();
  await browserExpect(
    teacher.getByRole('heading', { name: 'UI presenters', exact: true }),
  ).toBeVisible();
  await teacher.getByRole('link', { name: 'Rubric', exact: true }).click();
  await teacher.getByLabel('Rubric title').fill('UI feedback');
  await teacher.getByRole('button', { name: 'Publish rubric version' }).click();
  await browserExpect(teacher.getByText('Published rubric version 1.')).toBeVisible();
  await teacher.getByRole('link', { name: 'Sessions', exact: true }).click();
  await teacher.getByLabel('New session title').fill('UI presentation');
  await teacher.getByRole('button', { name: 'Create session', exact: true }).click();
  await browserExpect(
    teacher.getByRole('heading', { name: 'UI presentation', exact: true }),
  ).toBeVisible();
  await teacher.getByLabel('Team to present').selectOption({ label: 'UI presenters' });
  await teacher.getByLabel('Presentation seconds').fill('3600');
  await teacher.getByLabel('Evaluation seconds').fill('1800');
  await teacher.getByRole('button', { name: 'Queue presentation' }).click();
  await teacher.getByRole('button', { name: 'Open lobby' }).click();
  await teacher.getByRole('button', { name: 'Start live session' }).click();
  await teacher.getByRole('button', { name: 'Start presentation', exact: true }).click();
  await browserExpect(teacher.getByText('Media: connected', { exact: true })).toBeVisible();
  const peer = await pageFor('peer', 1);
  await peer.goto(teacher.url());
  await browserExpect(peer.getByText('Media: connected', { exact: true })).toBeVisible();
  expect(await peer.getByRole('heading', { name: 'Host controls' }).count()).toBe(0);
  expect(await peer.getByRole('button', { name: 'Share screen', exact: true }).count()).toBe(0);
  // Browser-driven desktop capture remains a separate Chromium acceptance path.
  if (browserEngine === 'chromium') {
    await teacher.getByLabel('Prefer this browser tab').check();
    await teacher.getByRole('button', { name: 'Share screen', exact: true }).click();
    await browserExpect(teacher.getByText('Screen share: sharing', { exact: true })).toBeVisible();
    await peer.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>(
        'video[aria-label="Shared presentation screen"]',
      );
      return !!video && video.videoWidth > 0 && video.readyState >= 2;
    });
    expect(await peer.evaluate(() => (window as any).capturedScreens.length)).toBe(0);
    await teacher.screenshot({ path: '.local/ui/live-session.png', fullPage: true });
    await teacher.getByRole('button', { name: 'Stop screen sharing', exact: true }).click();
    await teacher.waitForFunction(() =>
      (window as any).capturedScreens.every((stream: MediaStream) =>
        stream.getTracks().every((track) => track.readyState === 'ended'),
      ),
    );
  }
  await teacher.getByRole('button', { name: 'Open evaluation', exact: true }).click();
  await browserExpect(
    teacher.getByRole('button', { name: 'Complete round', exact: true }),
  ).toBeVisible();
  await peer.getByLabel('Clarity *', { exact: true }).selectOption('4');
  await peer
    .getByLabel('Constructive feedback (optional)', { exact: true })
    .fill('Thoughtful UI feedback');
  await peer.getByRole('button', { name: 'Submit evaluation' }).click();
  await browserExpect(
    peer.getByText('Your response is saved. Thank you for sharing your perspective.'),
  ).toBeVisible();
  await teacher.getByRole('button', { name: 'Refresh results' }).click();
  await browserExpect(teacher.locator('.metric-grid strong').first()).toHaveText('1 / 1');
  expect(await peer.getByRole('heading', { name: 'Staff results' }).count()).toBe(0);
  const documentIdentity = await teacher.evaluate(() => { (window as any).exportDocument = crypto.randomUUID(); return (window as any).exportDocument; });
  const download = teacher.waitForEvent('download');
  await teacher.getByRole('link', { name: 'Download CSV' }).click();
  const exported = await download;
  expect(await readFile((await exported.path())!, 'utf8')).toContain('Thoughtful UI feedback');
  expect(await teacher.evaluate(() => (window as any).exportDocument)).toBe(documentIdentity);
  await teacher.getByRole('button', { name: 'Complete round', exact: true }).click();
  await teacher.getByRole('button', { name: 'Close session', exact: true }).click();
  await browserExpect(teacher.getByText('Session completed', { exact: true })).toBeVisible();
  await browserExpect(peer.getByText('Session completed', { exact: true })).toBeVisible();
  const endedSession = new URL(teacher.url()).pathname.split('/').at(-1)!;
  await vi.waitFor(async () => expect((await fixture.owner.query('SELECT count(*)::int AS count FROM pulse.media_connections WHERE tenant_id=$1 AND session_id=$2 AND connected=true', [fixture.tenantId, endedSession])).rows[0].count).toBe(0), { timeout: 10_000 });
}, 60_000);

it('publishes explicit camera capture to another browser and stops capture on leaving the stage', async () => {
  const { snapshot } = await fixture.round(false);
  const teacher = await pageFor('teacher');
  const peer = await pageFor('peer', 1);
  const path = `${home()}/sessions/${snapshot.id}`;
  await Promise.all([teacher.goto(path), peer.goto(path)]);
  await browserExpect(teacher.getByText('Media: connected', { exact: true })).toBeVisible();
  await browserExpect(peer.getByText('Media: connected', { exact: true })).toBeVisible();
  expect(await teacher.evaluate(() => (window as any).capturedDevices.length)).toBe(0);
  await teacher.getByRole('button', { name: 'Join stage with devices' }).click();
  await browserExpect(teacher.getByText('Devices: publishing', { exact: true })).toBeVisible();
  await peer.waitForFunction(() => {
    const video = document.querySelector<HTMLVideoElement>('video[aria-label="teacher camera"]');
    return !!video && video.videoWidth > 0 && video.readyState >= 2;
  });
  await teacher.getByRole('button', { name: 'Leave stage & stop sharing' }).click();
  await teacher.waitForFunction(() =>
    (window as any).capturedDevices.every((stream: MediaStream) =>
      stream.getTracks().every((track) => track.readyState === 'ended'),
    ),
  );
  await browserExpect(teacher.getByText('Devices: idle', { exact: true })).toBeVisible();
}, 30_000);

it('manages institution roles and teacher assignment while preserving the last administrator', async () => {
  const admin = await pageFor('admin');
  await admin.goto(home());
  await admin.getByRole('link', { name: 'People & access' }).click();
  await admin.getByRole('button', { name: 'Suspend admin', exact: true }).click();
  await browserExpect(admin.getByRole('alert')).toContainText('retain an active administrator');
  await admin.getByLabel('Role for late', { exact: true }).selectOption('teacher');
  await browserExpect(admin.getByLabel('Role for late', { exact: true })).toHaveValue('teacher');
  await admin.getByLabel('Role for late', { exact: true }).selectOption('peer');
  await browserExpect(admin.getByLabel('Role for late', { exact: true })).toHaveValue('peer');
  await admin.getByRole('link', { name: 'Classes', exact: true }).click();
  await admin.locator('summary').filter({ hasText: 'Create a class' }).click();
  await admin.getByLabel('Class name', { exact: true }).fill('Admin class');
  await admin.getByLabel('Term', { exact: true }).fill('2026');
  await admin.getByRole('button', { name: 'Create class', exact: true }).click();
  await admin.getByRole('link', { name: 'Teachers', exact: true }).click();
  await admin.getByLabel('Assign a teacher').selectOption({ label: 'unassigned' });
  await admin.getByRole('button', { name: 'Assign teacher', exact: true }).click();
  await browserExpect(
    admin.locator('.people-list').getByText('unassigned', { exact: true }),
  ).toBeVisible();
  await admin.getByRole('button', { name: 'Remove assignment' }).click();
  await browserExpect(
    admin.locator('.people-list').getByText('unassigned', { exact: true }),
  ).toHaveCount(0);
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.screenshot({ path: '.local/ui/mobile-workspace.png', fullPage: true });
  expect(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}, 45_000);

it('refreshes one non-phase revision conflict before applying the same host command', async () => {
  const { snapshot } = await fixture.round(false);
  const teacher = await pageFor('teacher');
  await teacher.goto(`${home()}/sessions/${snapshot.id}`);
  await browserExpect(teacher.getByText('Media: connected', { exact: true })).toBeVisible();
  const connectionId = await vi.waitFor(async () => {
    const connection = await fixture.owner.query<{ id: string }>(
      'SELECT id FROM pulse.media_connections WHERE tenant_id=$1 AND session_id=$2 AND user_id=$3 AND connected',
      [fixture.tenantId, snapshot.id, fixture.users.teacher],
    );
    // Browser transport readiness can precede the asynchronous signed join webhook.
    expect(connection.rowCount).toBe(1);
    return connection.rows[0]!.id;
  }, { timeout: 5000, interval: 50 });
  let attempts = 0;
  await teacher.route(`**/rounds/${snapshot.rounds[0]!.id}/commands`, async (route) => {
    if (++attempts === 1) {
      const status = await teacher.evaluate(
        async ({ tenantId, sessionId, connectionId }) => {
          const base = `/api/tenants/${tenantId}`;
          const login = await (await fetch(`${base}/auth/session`)).json();
          return (
            await fetch(`${base}/sessions/${sessionId}/media/${connectionId}/stage`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-csrf-token': login.csrfToken },
              body: JSON.stringify({ enabled: true }),
            })
          ).status;
        },
        { tenantId: fixture.tenantId, sessionId: snapshot.id, connectionId },
      );
      expect(status).toBe(201);
    }
    await route.continue();
  });
  await teacher.getByRole('button', { name: 'Open evaluation', exact: true }).click();
  await browserExpect(
    teacher.getByRole('button', { name: 'Complete round', exact: true }),
  ).toBeVisible();
  expect(attempts).toBe(2);
}, 30_000);

it('refreshes a changed round phase without replaying the stale host command', async () => {
  const { snapshot } = await fixture.round(false);
  const teacher = await pageFor('teacher');
  await teacher.goto(`${home()}/sessions/${snapshot.id}`);
  await browserExpect(teacher.getByText('Media: connected', { exact: true })).toBeVisible();
  let attempts = 0;
  await teacher.route(`**/rounds/${snapshot.rounds[0]!.id}/commands`, async (route) => {
    if (++attempts === 1) await fixture.command(snapshot, 'open_evaluation', true);
    await route.continue();
  });
  await teacher.getByRole('button', { name: 'Open evaluation', exact: true }).click();
  await browserExpect(teacher.getByRole('alert')).toContainText('The session changed.');
  await browserExpect(
    teacher.getByRole('button', { name: 'Complete round', exact: true }),
  ).toBeVisible();
  expect(attempts).toBe(1);
}, 30_000);
