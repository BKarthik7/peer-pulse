import { expect, it } from 'vitest';
import { createServer } from 'node:http';
// @ts-expect-error Deployment checks execute directly as operator JavaScript.
import { waitPublicReady } from '../scripts/public-readiness.mjs';

it('requires consecutive healthy public responses after intermittent gateway startup failures', async () => {
  const statuses = [504, 200, 502, 200, 200, 200];
  let index = 0;
  const server = createServer((_request, response) => { response.writeHead(statuses[index++] ?? 503); response.end(); });
  await new Promise<void>(accept => server.listen(0, '127.0.0.1', accept));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test listener');
  try {
    const result = await waitPublicReady(`http://127.0.0.1:${address.port}`, undefined, { timeoutMs: 1000, intervalMs: 5 });
    expect(result).toEqual({ 504: 1, 502: 1, 200: 4 });
    expect(index).toBe(6);
    await expect(waitPublicReady(`http://127.0.0.1:${address.port}`, undefined, { timeoutMs: 40, intervalMs: 5 })).rejects.toThrow('did not settle');
  } finally { await new Promise<void>((accept, reject) => server.close(error => error ? reject(error) : accept())); }
});
