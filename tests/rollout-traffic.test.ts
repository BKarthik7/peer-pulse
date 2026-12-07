import { expect, it } from 'vitest';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
// @ts-expect-error Deployment checks execute directly as operator JavaScript.
import { checkRollingTraffic } from '../scripts/check-rollout.mjs';

it('fails an upgrade check for a brief public 502 even when readiness recovers', async () => {
  let status = 200;
  const server = createServer((_request, response) => { response.writeHead(status); response.end(); });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  const url = `http://127.0.0.1:${address.port}`;
  try {
    await expect(checkRollingTraffic(url, undefined, async () => {
      status = 502;
      await delay(40);
      status = 200;
      await delay(20);
    }, { intervalMs: 5 })).rejects.toThrow('502');
    await expect(checkRollingTraffic(url, undefined, () => delay(20), { intervalMs: 5 })).resolves.toBeUndefined();
  } finally { await new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept())); }
});
