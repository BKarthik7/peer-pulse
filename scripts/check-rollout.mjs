import assert from 'node:assert/strict';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

/** Observe real public traffic during an upgrade; never retry the upgrade itself. */
export async function checkRollingTraffic(publicUrl, ca, operation, { intervalMs = 200, timeoutMs = 5000 } = {}) {
  const url = new URL('/api/ready', publicUrl);
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const probe = () => new Promise(accept => {
    const request = get(url, { ca, agent: false, signal: AbortSignal.timeout(timeoutMs) }, response => {
      response.resume();
      response.once('end', () => accept(response.statusCode));
      response.once('error', () => accept('network'));
    });
    request.once('error', () => accept('network'));
  });
  assert.equal(await probe(), 200, 'Public readiness must work before the rolling upgrade');
  const failures = {};
  let requests = 0;
  let stopped = false;
  const monitor = (async () => {
    while (!stopped) {
      const status = await probe();
      requests++;
      if (status !== 200) failures[status] = (failures[status] ?? 0) + 1;
      if (!stopped) await delay(intervalMs);
    }
  })();
  try { await operation(); }
  finally { stopped = true; await monitor; }
  assert.deepEqual(failures, {}, `Public readiness failed during rolling upgrade: ${JSON.stringify(failures)}`);
  console.log(`Public readiness remained available across ${requests} requests during the rolling upgrade.`);
}
