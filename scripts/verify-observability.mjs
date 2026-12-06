import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { configureObservability } from './observability-config.mjs';
import { ObservabilityBootstrap } from './observability-bootstrap.mjs';

const project = `peer-pulse-observability-verify-${process.pid}-${Date.now().toString(36)}`;
const args = ['compose', '--env-file', '.local/stack/compose.env', '--env-file', '.local/observability/compose.env', '--project-name', project,
  '-f', 'compose.yaml', '-f', 'deploy/compose.observability.yaml', '-f', 'deploy/compose.validation.yaml'];
const run = (command, parameters) => new Promise((accept, reject) => {
  const child = spawn(command, parameters, { stdio: 'inherit', env: { ...process.env, PEERPULSE_VALIDATION_PROJECT: project, OTEL_TRACES_SAMPLE_RATIO: '1' } });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? accept() : reject(new Error('Observability validation command failed')));
});
const eventually = async operation => {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await operation()) return;
    await new Promise(accept => setTimeout(accept, 1000));
  }
  throw new Error('Expected telemetry did not arrive within the acceptance deadline');
};

await run(process.execPath, ['scripts/stack-config.mjs']);
const state = await configureObservability();
if (process.env.GITHUB_ACTIONS) for (const value of Object.values(state)) if (typeof value === 'string') console.log(`::add-mask::${value}`);
const ca = await readFile('.local/observability/ca.crt');
const operator = new ObservabilityBootstrap(state, ca, 'https://localhost:9200', 'https://localhost:5601');
try {
  await run('docker', [...args, 'config', '--quiet']);
  await run('docker', [...args, 'build']);
  await run('docker', [...args, 'run', '--rm', '--no-deps', 'observability-files']);
  await run('docker', [...args, 'run', '--rm', '--no-deps', 'logstash', '--path.data', '/tmp/config-check', '--config.test_and_exit']);
  await run('docker', [...args, 'up', '-d', '--wait', '--wait-timeout', '420']);
  await run('docker', [...args, 'wait', 'observability-dashboards']);
  const { publicUrl } = JSON.parse(await readFile('.local/stack/state.json', 'utf8'));
  const traceId = randomBytes(16).toString('hex');
  const canary = `private-canary-${randomBytes(12).toString('hex')}`;
  const response = await fetch(`${publicUrl}/api/ready?access_token=${canary}`, { headers: { traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` } });
  assert.equal(response.status, 200, 'The application readiness route must be available');
  assert.equal(response.headers.get('x-trace-id'), traceId);
  for (const stream of ['logs', 'traces']) {
    await eventually(async () => {
      const result = await operator.send(operator.elasticsearch, `/pulse-${stream}-*/_search`, 'POST', { query: { term: { traceId } }, size: 20 });
      if (result.status !== 200 || !result.data.hits.hits.length) return false;
      const sources = result.data.hits.hits.map(hit => hit._source);
      assert(!JSON.stringify(sources).includes(canary), 'Credential-bearing query values must not be indexed');
      for (const source of sources) for (const key of ['message', 'feedback', 'authorization', 'headers', 'document']) assert(!(key in source));
      if (stream === 'traces') {
        assert(sources.some(source => source.name === 'GET /api/ready'));
        assert(sources.some(source => source.name === 'postgresql.transaction'));
      }
      return true;
    });
  }
  const writer = new ObservabilityBootstrap({ elasticPassword: state.writerPassword }, ca, operator.elasticsearch, operator.kibana, 'pulse_ingest');
  assert.equal((await writer.send(operator.elasticsearch, '/_security/user')).status, 403);
  assert.equal((await writer.send(operator.elasticsearch, '/pulse-logs-*/_search')).status, 403);
  const observer = new ObservabilityBootstrap({ elasticPassword: state.observerPassword }, ca, operator.elasticsearch, operator.kibana, 'pulse_observer');
  assert.equal((await observer.send(operator.elasticsearch, '/pulse-logs-*/_search')).status, 200, 'The provisioned observer must be able to read telemetry');
  assert.equal((await observer.send(operator.elasticsearch, '/_security/user')).status, 403);
  assert.equal((await observer.send(operator.elasticsearch, '/pulse-forbidden-index', 'PUT', {})).status, 403);
  const dashboard = await observer.send(operator.kibana, '/api/saved_objects/dashboard/peer-pulse-operations');
  assert.equal(dashboard.status, 200, 'The read-only observer must be able to open the provisioned dashboard');
  assert.equal(dashboard.data.attributes.title, 'PeerPulse operations');
  await eventually(async () => {
    const result = await fetch('http://localhost:9090/api/v1/query?query=up%7Bjob%3D%22peer-pulse-api%22%7D');
    if (!result.ok) return false;
    const body = await result.json();
    return body.data.result.some(sample => sample.value[1] === '1');
  });
  const policy = await operator.send(operator.elasticsearch, '/_ilm/policy/pulse-logs');
  assert.equal(policy.data['pulse-logs'].policy.phases.delete.min_age, '7d');
  const license = await operator.send(operator.elasticsearch, '/_license');
  assert.equal(license.data.license.type, 'basic');
  console.log('Real stdout → Fluent Bit → Logstash → Elasticsearch ingestion, correlated OTLP spans, private metrics, operator dashboards, role isolation and retention passed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Observability acceptance failed');
  try { await run('docker', [...args, 'logs', '--no-color', '--tail', '60', 'elasticsearch', 'logstash', 'kibana', 'fluent-bit', 'observability-storage', 'observability-dashboards']); } catch {}
  process.exitCode = 1;
} finally {
  // Only this uniquely named acceptance project's data is disposable.
  try { await run('docker', [...args, 'down', '--volumes', '--remove-orphans', '--timeout', '15']); }
  catch { process.exitCode = 1; }
}
