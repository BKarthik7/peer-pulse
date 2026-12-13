import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

const state = JSON.parse(await readFile('.local/stack/state.json', 'utf8'));
const publicUrl = process.env.STACK_PUBLIC_URL ?? state.publicUrl;
const keycloakUrl = process.env.STACK_KEYCLOAK_URL ?? state.keycloakUrl;
const allowed = new Set([new URL(publicUrl).origin, new URL(keycloakUrl).origin]);
const browsers = [];
const errors = [];
const externalRequests = [];
const pages = [];
const mask = (value) => {
  if (process.env.GITHUB_ACTIONS && value) console.log(`::add-mask::${value}`);
};

async function pageFor(browser) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 960 },
    acceptDownloads: true,
    ignoreHTTPSErrors: false,
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    for (const key of ['code', 'state', 'access_token', 'id_token'])
      mask(url.searchParams.get(key));
    if (['http:', 'https:'].includes(url.protocol) && !allowed.has(url.origin)) {
      externalRequests.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('websocket', (socket) => {
    const url = new URL(socket.url());
    mask(url.searchParams.get('access_token'));
  });
  await page.addInitScript(
    ({ forceRelay, forceTls }) => {
      window.observedIceServers = [];
      window.mediaConnections = [];
      window.screenCaptures = [];
      const capture = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getDisplayMedia = async (options) => {
        const stream = await capture(options);
        window.screenCaptures.push(stream);
        return stream;
      };
      const original = window.RTCPeerConnection;
      const configure = (configuration) => {
        if (!forceRelay) return configuration;
        const restricted = { ...configuration, iceTransportPolicy: 'relay' };
        if (forceTls && configuration?.iceServers)
          restricted.iceServers = configuration.iceServers
            .map((server) => ({
              ...server,
              urls: (Array.isArray(server.urls) ? server.urls : [server.urls]).filter((url) =>
                url.startsWith('turns:'),
              ),
            }))
            .filter((server) => server.urls.length > 0);
        return restricted;
      };
      const observe = (config) => {
        for (const server of config?.iceServers ?? [])
          window.observedIceServers.push(
            ...(Array.isArray(server.urls) ? server.urls : [server.urls]),
          );
      };
      window.RTCPeerConnection = class extends original {
        constructor(configuration) {
          configuration = configure(configuration);
          observe(configuration);
          super(configuration);
          this.peerPulseCandidates = [];
          this.peerPulseIceErrors = [];
          this.addEventListener('icecandidateerror', (event) => {
            if (this.peerPulseIceErrors.length < 8)
              this.peerPulseIceErrors.push({
                code: event.errorCode,
                transport: event.url?.startsWith('turns:') ? 'tls' : 'udp',
                phase: /resolve|lookup|dns/i.test(event.errorText)
                  ? 'dns'
                  : /cert|tls|ssl/i.test(event.errorText)
                    ? 'tls'
                    : /allocat/i.test(event.errorText)
                      ? 'allocation'
                      : 'network',
              });
          });
          this.addEventListener('icecandidate', ({ candidate }) => {
            if (candidate)
              this.peerPulseCandidates.push({
                type: candidate.type,
                port: candidate.port,
                protocol: candidate.protocol,
              });
          });
          window.mediaConnections.push(this);
        }
        setConfiguration(configuration) {
          configuration = configure(configuration);
          observe(configuration);
          return super.setConfiguration(configuration);
        }
      };
    },
    {
      forceRelay: process.env.STACK_MEDIA_RELAY === '1',
      forceTls: process.env.STACK_MEDIA_RELAY_TLS === '1',
    },
  );
  pages.push(page);
  return page;
}

async function signIn(page, tenant, username, destination = `/t/${tenant.slug}`) {
  const user = tenant.users.find((user) => user.username === username);
  assert(user, 'Expected local account');
  mask(user.password);
  await page.goto(`${publicUrl}${destination}`);
  await page.getByRole('link', { name: 'Sign in with institution' }).click();
  await page.locator('#username').fill(user.username);
  await page.locator('#password').fill(user.password);
  await page.locator('#kc-login').click();
  await page.waitForURL(`${publicUrl}${destination}`);
  const authentication = await page.evaluate(
    async (id) => (await fetch(`/api/tenants/${id}/auth/session`)).json(),
    tenant.id,
  );
  assert.equal(authentication.principal.role, user.role);
  assert.equal(authentication.principal.tenantId, tenant.id);
}

try {
  const ready = await fetch(`${publicUrl}/api/ready`);
  assert.equal(ready.status, 200, 'Packaged API must query its database with runtime credentials');
  for (let index = 0; index < 2; index++)
    browsers.push(
      await chromium.launch({
        channel: 'chrome',
        headless: true,
        args: [
          '--no-sandbox',
          '--auto-accept-this-tab-capture',
          '--enable-usermedia-screen-capturing',
        ],
      }),
    );
  const tenant = state.tenants[0];
  const teacher = await pageFor(browsers[0]);
  await signIn(teacher, tenant, 'teacher');
  await teacher.locator('summary').filter({ hasText: 'Create a class' }).click();
  await teacher.getByLabel('Class name', { exact: true }).fill('Self-hosted class');
  await teacher.getByLabel('Term', { exact: true }).fill('Local evaluation');
  await teacher.getByRole('button', { name: 'Create class', exact: true }).click();
  await teacher.waitForURL(/\/classes\/[a-f0-9-]+$/);
  const classPath = new URL(teacher.url()).pathname;
  await teacher.reload();
  await expect(teacher.getByRole('heading', { name: 'Self-hosted class' })).toBeVisible();
  assert.equal(new URL(teacher.url()).pathname, classPath);
  await teacher.getByRole('link', { name: 'Roster', exact: true }).click();
  await teacher.locator('summary').filter({ hasText: 'Import students from CSV' }).click();
  const roster = tenant.users.filter((user) => ['presenter', 'peer1'].includes(user.username));
  await teacher
    .getByLabel('Roster CSV', { exact: true })
    .fill(
      'subject,display_name\n' +
        roster.map((user) => `${user.subject},${user.displayName}`).join('\n'),
    );
  await teacher.getByRole('button', { name: 'Preview import' }).click();
  await teacher.getByRole('button', { name: 'Import checked roster' }).click();
  await expect(teacher.getByText('Imported 2 students.')).toBeVisible();
  await teacher.getByRole('link', { name: 'Projects', exact: true }).click();
  await teacher.locator('summary').filter({ hasText: 'Create a project' }).click();
  await teacher.getByLabel('Project title').fill('Self-hosted project');
  await teacher.getByRole('button', { name: 'Create project', exact: true }).click();
  await teacher.waitForURL(/\/projects\/[a-f0-9-]+$/);
  const projectPath = new URL(teacher.url()).pathname;
  await teacher.getByRole('link', { name: 'Teams', exact: true }).click();
  await teacher.goBack();
  assert.equal(new URL(teacher.url()).pathname, projectPath);
  await teacher.goForward();
  await teacher.getByLabel('Team name', { exact: true }).fill('Presenting team');
  await teacher.getByLabel('Presenter', { exact: true }).check();
  await teacher.getByRole('button', { name: 'Create team', exact: true }).click();
  await expect(
    teacher.getByRole('heading', { name: 'Presenting team', exact: true }),
  ).toBeVisible();
  await teacher.getByRole('link', { name: 'Rubric', exact: true }).click();
  await teacher.getByRole('button', { name: 'Publish rubric version' }).click();
  await expect(teacher.getByText('Published rubric version 1.')).toBeVisible();
  await teacher.getByRole('link', { name: 'Sessions', exact: true }).click();
  await teacher.getByLabel('New session title').fill('Self-hosted presentation');
  await teacher.getByRole('button', { name: 'Create session', exact: true }).click();
  await expect(
    teacher.getByRole('heading', { name: 'Self-hosted presentation', exact: true }),
  ).toBeVisible();
  const destination = new URL(teacher.url()).pathname;
  const sessionId = destination.split('/').at(-1);
  await teacher.getByLabel('Team to present').selectOption({ label: 'Presenting team' });
  await teacher.getByRole('button', { name: 'Queue presentation' }).click();
  await teacher.getByRole('button', { name: 'Open lobby' }).click();
  await teacher.getByRole('button', { name: 'Start live session' }).click();
  await teacher.getByRole('button', { name: 'Start presentation', exact: true }).click();
  await expect(teacher.getByText('Media: connected', { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  const peer = await pageFor(browsers[1]);
  await signIn(peer, tenant, 'peer1', destination);
  await expect(peer.getByText('Media: connected', { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await teacher.getByLabel('Prefer this browser tab').check();
  await teacher.getByRole('button', { name: 'Share screen', exact: true }).click();
  await expect(teacher.getByText('Screen share: sharing', { exact: true })).toBeVisible();
  await peer.waitForFunction(() => {
    const video = document.querySelector('video[aria-label="Shared presentation screen"]');
    return video && video.videoWidth > 0 && video.readyState >= 2;
  });
  if (process.env.STACK_RECOVERY_CHECK === '1') {
    assert(process.send && process.connected, 'The controlled restart requires a parent IPC channel');
    const checkpoint = (request, response) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { process.off('message', complete); reject(new Error('Controlled service restart did not finish within 120 seconds')); }, 120_000);
      function complete(message) {
        if (message?.type !== response) return;
        clearTimeout(timer);
        process.off('message', complete);
        resolve();
      }
      process.on('message', complete);
      process.send({ type: request });
    });
    const connected = async () => {
      for (const page of [teacher, peer]) {
        await expect(page.getByText('Live updates: connected', { exact: true })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText('Media: connected', { exact: true })).toBeVisible({ timeout: 30_000 });
      }
    };
    const movingScreen = async () => {
      await peer.waitForFunction(() => {
        const video = document.querySelector('video[aria-label="Shared presentation screen"]');
        return video && video.videoWidth > 0 && video.readyState >= 2 && video.srcObject instanceof MediaStream && video.srcObject.getVideoTracks().some(track => track.readyState === 'live');
      });
      const before = await peer.locator('video[aria-label="Shared presentation screen"]').evaluate(video => video.currentTime);
      await peer.waitForFunction(time => {
        const video = document.querySelector('video[aria-label="Shared presentation screen"]');
        return video && video.videoWidth > 0 && video.readyState >= 2 && video.currentTime > time + 1;
      }, before, { timeout: 30_000 });
    };
    await checkpoint('screen-ready', 'api-recovery-complete');
    await connected();
    await movingScreen();
    assert.equal(await teacher.evaluate(() => window.screenCaptures.length), 1);
    assert(await teacher.evaluate(() => window.screenCaptures[0].getVideoTracks()[0].readyState === 'live'), 'API rolling restart must preserve the active capture');
    console.log('API rolling restart retained moving screen playback and the original capture.');
    await checkpoint('api-verified', 'gateway-recovery-complete');
    await connected();
    assert.equal(await teacher.evaluate(() => window.screenCaptures.length), 1, 'Gateway recovery must never request capture automatically');
    const ended = await teacher.evaluate(() => window.screenCaptures[0].getVideoTracks()[0].readyState === 'ended');
    if (ended) {
      assert(await teacher.evaluate(() => window.screenCaptures.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))), 'All capture must stop after lease renewal fails');
      await teacher.getByRole('button', { name: 'Share screen', exact: true }).click();
      await expect(teacher.getByText('Screen share: sharing', { exact: true })).toBeVisible({ timeout: 20_000 });
      assert.equal(await teacher.evaluate(() => window.screenCaptures.length), 2, 'Ended capture requires exactly one new user gesture');
    }
    await movingScreen();
    console.log(`Gateway restart recovered screen playback; fresh user capture required: ${ended}.`);
  }
  if (process.env.STACK_MEDIA_RELAY === '1') {
    for (const page of [teacher, peer]) {
      await expect(async () => {
        const types = await page.evaluate(async () => {
          const types = [];
          for (const connection of window.mediaConnections) {
            if (connection.connectionState !== 'connected') continue;
            if (connection.getConfiguration().iceTransportPolicy !== 'relay')
              throw new Error('Forced relay policy was not retained');
            const stats = await connection.getStats();
            for (const transport of stats.values()) {
              if (transport.type !== 'transport' || !transport.selectedCandidatePairId) continue;
              const pair = stats.get(transport.selectedCandidatePairId);
              const local = stats.get(pair.localCandidateId);
              const gathered = connection.peerPulseCandidates;
              // RFC 8445 7.2.5.3.1: a mapped peer-reflexive candidate keeps its
              // original base. Embedded TURN can expose another local IP for
              // the same allocation port; that still uses the relay transport.
              types.push({
                selected: local.candidateType,
                onlyRelaysGathered:
                  gathered.length > 0 && gathered.every((candidate) => candidate.type === 'relay'),
                relayBase:
                  local.candidateType === 'relay' ||
                  (local.candidateType === 'prflx' &&
                    gathered.some(
                      (candidate) =>
                        candidate.type === 'relay' &&
                        candidate.port === local.port &&
                        candidate.protocol === local.protocol,
                    )),
              });
            }
          }
          return types;
        });
        assert(
          types.length > 0 && types.every((type) => type.onlyRelaysGathered && type.relayBase),
          `Screen playback must use the self-hosted TURN relay; selected transport types: ${JSON.stringify(types)}`,
        );
      }).toPass({ timeout: 10_000, intervals: [100, 250, 500] });
    }
  }
  assert.equal(await peer.evaluate(() => window.screenCaptures.length), 0);
  await teacher.getByRole('button', { name: 'Stop screen sharing', exact: true }).click();
  await teacher.waitForFunction(() =>
    window.screenCaptures.every((stream) =>
      stream.getTracks().every((track) => track.readyState === 'ended'),
    ),
  );
  await teacher.getByRole('button', { name: 'Open evaluation', exact: true }).click();
  await peer.getByLabel('Clarity *', { exact: true }).selectOption('4');
  await peer
    .getByLabel('Constructive feedback (optional)', { exact: true })
    .fill('Self-hosted feedback');
  await peer.getByRole('button', { name: 'Submit evaluation' }).click();
  await expect(
    peer.getByText('Your response is saved. Thank you for sharing your perspective.'),
  ).toBeVisible();
  await teacher.getByRole('button', { name: 'Refresh results' }).click();
  await expect(teacher.locator('.metric-grid strong').first()).toHaveText('1 / 1');
  const downloaded = teacher.waitForEvent('download');
  await teacher.getByRole('link', { name: 'Download CSV' }).click();
  const download = await downloaded;
  assert.match(await readFile(await download.path(), 'utf8'), /Self-hosted feedback/);
  const ice = (
    await Promise.all(pages.map((page) => page.evaluate(() => window.observedIceServers)))
  ).flat();
  if (process.env.STACK_MEDIA_RELAY_TLS === '1')
    assert(
      ice.length > 0 && ice.every((url) => url === 'turns:127.0.0.1:443?transport=tcp'),
      'The IPv4 profile must use the actual embedded TURN/TLS advertised endpoint',
    );
  assert(ice.length > 0, 'The browser must receive explicit self-hosted ICE servers');
  assert(
    ice.every((url) =>
      /^(stun|turn|turns):(localhost|turn\.localhost|127\.0\.0\.1)(:\d+)?(\?.*)?$/.test(url),
    ),
    'ICE discovery must not use public providers',
  );
  const other = state.tenants[1];
  const isolated = await pageFor(browsers[0]);
  await signIn(isolated, other, 'teacher');
  assert.equal(
    await isolated.evaluate(
      async ({ tenantId, sessionId }) =>
        (await fetch(`/api/tenants/${tenantId}/sessions/${sessionId}`)).status,
      { tenantId: other.id, sessionId },
    ),
    404,
  );
  const cachedCookies = await peer.context().cookies(publicUrl);
  const revoked = await peer.evaluate(
    async ({ tenantId, sessionId }) => {
      const base = `/api/tenants/${tenantId}`;
      const authentication = await (await fetch(`${base}/auth/session`)).json();
      const response = await fetch(`${base}/sessions/${sessionId}/media/access`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': authentication.csrfToken },
        body: JSON.stringify({ connectionId: crypto.randomUUID() }),
      });
      if (response.status !== 201)
        throw new Error('Expected a fresh media grant for revocation acceptance');
      const grant = await response.json();
      const socket = new URL(grant.serverUrl);
      socket.pathname = socket.pathname.replace(/\/$/, '') + '/rtc';
      socket.searchParams.set('access_token', grant.token);
      const validate = new URL(socket);
      validate.protocol = validate.protocol === 'wss:' ? 'https:' : 'http:';
      validate.pathname += '/validate';
      const before = (await fetch(validate)).status;
      const logout = (
        await fetch(`${base}/auth/session`, {
          method: 'DELETE',
          headers: { 'x-csrf-token': authentication.csrfToken },
        })
      ).status;
      return { before, logout, socket: socket.href, validate: validate.href };
    },
    { tenantId: tenant.id, sessionId },
  );
  mask(new URL(revoked.socket).searchParams.get('access_token'));
  assert.equal(revoked.before, 200, 'The proxy must accept the valid grant before revocation');
  assert.equal(revoked.logout, 204);
  // Retain both the old JWT and its old HttpOnly cookie, as an attacker could.
  await peer.context().addCookies(cachedCookies);
  assert.equal(
    await peer.evaluate(async (url) => (await fetch(url)).status, revoked.validate),
    403,
  );
  const reentry = await peer.evaluate(
    (url) =>
      new Promise((resolve) => {
        const socket = new WebSocket(url);
        const timeout = setTimeout(() => {
          socket.close();
          resolve('timeout');
        }, 5000);
        socket.onopen = () => {
          clearTimeout(timeout);
          socket.close();
          resolve('opened');
        };
        socket.onerror = () => {
          clearTimeout(timeout);
          socket.close();
          resolve('denied');
        };
      }),
    revoked.socket,
  );
  assert.equal(reentry, 'denied', 'Revoked credentials must not establish a signaling WebSocket');
  console.log('Cached JWT and cookie reentry was denied synchronously by the signaling proxy.');
  await teacher.getByRole('button', { name: 'Complete round', exact: true }).click();
  await teacher.getByRole('button', { name: 'Close session', exact: true }).click();
  await expect(teacher.getByText('Session completed', { exact: true })).toBeVisible();
  const secondTab = await teacher.context().newPage();
  pages.push(secondTab);
  await secondTab.goto(`${publicUrl}/t/${tenant.slug}`);
  await expect(secondTab.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await teacher.getByRole('button', { name: 'Sign out' }).click();
  await expect(secondTab.getByRole('link', { name: 'Sign in with institution' })).toBeVisible({ timeout: 5000 });
  await teacher.locator('form.form-actions input[type="submit"]').click();
  await teacher.waitForURL(`${publicUrl}/t/${tenant.slug}?signedOut=1`);
  await expect(teacher.getByText('You have signed out of this institution.')).toBeVisible();
  await teacher.getByRole('link', { name: 'Sign in with institution' }).click();
  await expect(teacher.locator('#username')).toBeVisible();
  assert.deepEqual(externalRequests, [], 'Application pages must not require external services');
  assert.deepEqual(errors, [], 'Application pages must not throw browser errors');
  console.log(
    'Real Keycloak sign-in, session-link return, self-hosted screen media, evaluation, CSV and tenant isolation passed.',
  );
} catch (error) {
  for (const page of pages) {
    const states = await page
      .evaluate(async () =>
        Promise.all(
          window.mediaConnections.map(async (connection) => {
            const stats = await connection.getStats();
            const pairs = [...stats.values()].filter((stat) => stat.type === 'candidate-pair');
            return {
              state: connection.connectionState,
              ice: connection.iceConnectionState,
              gathering: connection.iceGatheringState,
              signaling: connection.signalingState,
              checkedPairs: pairs.length,
              succeededPairs: pairs.filter((pair) => pair.state === 'succeeded').length,
              iceErrors: connection.peerPulseIceErrors,
            };
          }),
        ),
      )
      .catch(() => []);
    console.error('Sanitized media transport states:', JSON.stringify(states));
  }
  throw error;
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
}
