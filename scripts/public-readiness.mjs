import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

/** Gateway programming is asynchronous; require the actual public route to settle. */
export async function waitPublicReady(publicUrl, ca, { timeoutMs = 60_000, intervalMs = 500, consecutive = 3 } = {}) {
  const url = new URL('/api/ready', publicUrl);
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const deadline = performance.now() + timeoutMs;
  const statuses = {};
  let healthy = 0;
  while (performance.now() < deadline) {
    const status = await new Promise(resolve => {
      const request = get(url, { ca, agent: false, signal: AbortSignal.timeout(Math.max(1, Math.min(2000, Math.ceil(deadline - performance.now())))) }, response => {
        response.resume();
        response.once('end', () => resolve(response.statusCode));
        response.once('error', () => resolve('network'));
      });
      request.once('error', () => resolve('network'));
    });
    statuses[status] = (statuses[status] ?? 0) + 1;
    healthy = status === 200 ? healthy + 1 : 0;
    if (healthy >= consecutive) return statuses;
    await delay(Math.min(intervalMs, Math.max(0, deadline - performance.now())));
  }
  throw new Error(`Public readiness did not settle within ${timeoutMs}ms: ${JSON.stringify(statuses)}`);
}
