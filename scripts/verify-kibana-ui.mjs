import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { run } from './cluster.mjs';

/** Prove that the read-only operator can render real dashboard metrics. */
export async function verifyKibanaUi(deployment, state, trustDatabase) {
  const nickname = `peer-pulse-kibana-ui-${process.pid}`;
  let trusted = false, browser, forward, closed;
  let stage = 'opening the private dashboard connection';
  try {
    if (process.env.GITHUB_ACTIONS === 'true') {
      assert(trustDatabase, 'CI browser trust database must already be initialized');
      await run('certutil', ['-A', '-d', trustDatabase, '-n', nickname, '-t', 'C,,', '-i', '.local/observability/ca.crt']);
      trusted = true;
      console.log(`::add-mask::${state.observerPassword}`);
    }
    forward = spawn(resolve('.local/bin/kubectl'), ['--kubeconfig', deployment.kubeconfig, '--context', deployment.context, 'port-forward', '-n', 'peer-pulse-observability', 'service/kibana', ':5601', '--address', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    closed = new Promise(accept => forward.once('close', accept));
    const port = await new Promise((accept, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Dashboard forwarding timed out')), 30_000);
      forward.once('error', () => { clearTimeout(timer); reject(new Error('Dashboard forwarding failed')); });
      forward.once('close', () => { clearTimeout(timer); reject(new Error('Dashboard forwarding ended')); });
      forward.stderr.on('data', () => {});
      forward.stdout.on('data', chunk => {
        output = (output + chunk).slice(-2000);
        const match = /Forwarding from 127\.0\.0\.1:(\d+) -> 5601/.exec(output);
        if (match) { clearTimeout(timer); accept(Number(match[1])); }
      });
    });
    const url = `https://localhost:${port}`;
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
    stage = 'rendering the actual dashboard';
    await verifyDashboardPage(browser, url, state);
  } catch {
    throw new Error(`Kibana browser validation failed while ${stage}; credentials and browser payloads were suppressed.`);
  } finally {
    forward?.kill('SIGTERM');
    const force = setTimeout(() => forward?.kill('SIGKILL'), 5000);
    await Promise.allSettled([browser?.close(), closed]);
    clearTimeout(force);
    if (trusted) await run('certutil', ['-D', '-d', trustDatabase, '-n', nickname]);
  }
}

/** Shared by native loopback validation and the strict-TLS Kubernetes check. */
export async function verifyDashboardPage(browser, url, state, onFailure) {
  let context, page;
  const diagnostics = [];
  let stage = 'creating the isolated browser context';
  try {
    context = await browser.newContext({ ignoreHTTPSErrors: false, viewport: { width: 1600, height: 1100 } });
    let externalRequests = 0, pageErrors = 0;
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      if (['http:', 'https:'].includes(target.protocol) && target.origin !== url) { externalRequests++; return route.abort(); }
      return route.continue();
    });
    page = await context.newPage();
    page.on('pageerror', error => { pageErrors++; if (diagnostics.length < 10) diagnostics.push(String(error.message).slice(0, 2000)); });
    page.on('console', message => { if (message.type() === 'error' && diagnostics.length < 10) diagnostics.push(message.text().slice(0, 2000)); });
    stage = 'signing in as the read-only observer';
    await page.goto(`${url}/app/dashboards#/view/peer-pulse-operations`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.getByLabel('Username', { exact: true }).fill('pulse_observer', { timeout: 60_000 });
    await page.getByLabel('Password', { exact: true }).fill(state.observerPassword);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForURL(location => !location.pathname.startsWith('/login'), { timeout: 60_000 });
    await page.goto(`${url}/app/dashboards#/view/peer-pulse-operations`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    stage = 'rendering the saved dashboard and its metrics';
    await expect(page.getByText('PeerPulse operations', { exact: true }).first()).toBeVisible({ timeout: 90_000 });
    for (const title of ['API requests', 'Application errors', 'Mean API latency (ms)', 'Media handshakes', 'Correlated PeerPulse events']) await expect(page.getByText(title, { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    const metrics = page.locator('[data-test-subj="metric_value"]:visible, .mtrVis__value:visible');
    await expect(metrics).toHaveCount(4, { timeout: 60_000 });
    await expect.poll(async () => Number.parseFloat((await metrics.first().innerText()).replaceAll(',', '')), { timeout: 60_000 }).toBeGreaterThan(0);
    await expect(page.getByText('peer-pulse-api', { exact: true }).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('[data-test-subj="embeddableError"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    assert.equal(externalRequests, 0, 'The dashboard must not require external runtime services');
    assert.equal(pageErrors, 0, 'Dashboard rendering must not raise browser errors');
    console.log(`Kibana browser login and read-only dashboard rendering passed: four metric panels, nonzero API traffic, correlated events, ${new URL(url).protocol === 'https:' ? 'strict TLS' : 'isolated loopback HTTP rendering check'} and no external requests.`);
  } catch {
    if (page && onFailure) await onFailure(page, { stage, diagnostics }).catch(() => {});
    throw new Error(`Kibana browser validation failed while ${stage}; credentials and browser payloads were suppressed.`);
  } finally { await context?.close().catch(() => {}); }
}
