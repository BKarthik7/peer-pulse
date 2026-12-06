import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** Confirm that a rejected credential query is correlated but never written to logs. */
export async function checkMediaLogs(publicUrl, collectLogs, ca) {
  const canary = `peer-pulse-private-query-${randomUUID()}`;
  const url = new URL('/media/rtc/validate', publicUrl);
  url.searchParams.set('access_token', canary);
  const result = await new Promise((accept, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      { ca },
      (response) => {
        response.resume();
        response.once('end', () =>
          accept({ status: response.statusCode, traceId: response.headers['x-trace-id'] }),
        );
      },
    );
    request.setTimeout(5000, () => request.destroy(new Error('Media logging probe timed out')));
    request.once('error', reject);
    request.end();
  });
  assert.equal(result.status, 403, 'The invalid media credential must be rejected');
  assert.equal(typeof result.traceId, 'string');
  assert.match(result.traceId, /^[a-f0-9]{32}$/);
  const logs = await collectLogs();
  assert(
    !logs.includes(canary),
    'Media credential queries must not appear in application or gateway logs',
  );
  assert(
    logs.includes(result.traceId),
    'The rejected request must still have a traceable log entry',
  );
  console.log('Rejected media credential queries remain private and traceable in service logs.');
}
