import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ObservabilityBootstrap } from '/workspace/bootstrap.mjs';

const traceId = process.env.VALIDATION_TRACE_ID;
const canary = process.env.VALIDATION_CANARY;
const client = new ObservabilityBootstrap({ elasticPassword: process.env.ELASTIC_PASSWORD }, await readFile('/run/ca/ca.crt'));
async function eventually(operation) {
  for (let attempt = 0; attempt < 90; attempt++) {
    if (await operation()) return;
    await new Promise(accept => setTimeout(accept, 1000));
  }
  throw new Error('Kubernetes telemetry did not arrive within the acceptance deadline');
}

try {
  for (const stream of ['logs', 'traces']) await eventually(async () => {
    const result = await client.send(client.elasticsearch, `/pulse-${stream}-*/_search`, 'POST', { query: { term: { traceId } }, size: 20 });
    assert.equal(result.status, 200, 'The operator must be able to query telemetry');
    const documents = result.data.hits.hits.map(hit => hit._source);
    if (!documents.length) return false;
    assert(!JSON.stringify(documents).includes(canary), 'Credential query canaries must not enter telemetry');
    if (stream === 'traces') {
      const server = documents.find(document => document.name === 'GET /api/ready');
      const database = documents.find(document => document.name === 'postgresql.transaction');
      if (!server || !database) return false;
      assert.equal(database.parentSpanId, server.spanId, 'Database spans must belong to the real HTTP request');
    }
    return true;
  });
  await eventually(async () => {
    const response = await fetch('http://prometheus:9090/api/v1/query?query=up%7Bjob%3D%22peer-pulse-api%22%7D');
    if (!response.ok) return false;
    const body = await response.json();
    return body.data.result.length === 2 && body.data.result.every(sample => sample.value[1] === '1');
  });
  assert.equal((await client.send(client.kibana, '/api/saved_objects/dashboard/peer-pulse-operations')).status, 200);
  console.log('Kubernetes stdout ingestion, correlated HTTP/database spans, dashboard access and metrics from both API replicas passed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Kubernetes telemetry acceptance failed');
  process.exitCode = 1;
}
