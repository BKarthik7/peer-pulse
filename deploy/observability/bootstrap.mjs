import { request } from 'node:https';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dashboardObjects } from './dashboard.mjs';

/** Operator-only credentials never enter application or collector configuration. */
export class ObservabilityBootstrap {
  constructor(state, ca, elasticsearch = 'https://elasticsearch:9200', kibana = 'https://kibana:5601', username = 'elastic') {
    this.state = state;
    this.ca = ca;
    this.elasticsearch = elasticsearch;
    this.kibana = kibana;
    this.username = username;
  }

  async send(origin, path, method = 'GET', body, contentType = 'application/json') {
    const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body);
    return new Promise((accept, reject) => {
      const req = request(new URL(path, origin), {
        method, ca: this.ca, timeout: 5000,
        headers: {
          authorization: `Basic ${Buffer.from(`${this.username}:${this.state.elasticPassword}`).toString('base64')}`,
          'content-type': contentType, 'kbn-xsrf': 'peer-pulse-bootstrap',
          ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        },
      }, response => {
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 4 * 1024 * 1024) req.destroy(new Error('Oversized observability response'));
          else chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('end', () => {
          try {
            const text = Buffer.concat(chunks).toString();
            accept({ status: response.statusCode, data: text ? JSON.parse(text) : {} });
          } catch { reject(new Error('Invalid observability endpoint response')); }
        });
      });
      req.once('timeout', () => req.destroy(new Error('Observability endpoint timed out')));
      req.once('error', () => reject(new Error('Observability endpoint connection failed')));
      req.end(payload);
    });
  }

  async update(origin, path, body, method = 'PUT') {
    const result = await this.send(origin, path, method, body);
    if (result.status < 200 || result.status >= 300) throw new Error(`Observability setup request failed with status ${result.status}`);
    return result.data;
  }

  async wait(origin, path) {
    for (let attempt = 0; attempt < 120; attempt++) {
      try { if ((await this.send(origin, path)).status === 200) return; } catch {}
      await new Promise(accept => setTimeout(accept, 1000));
    }
    throw new Error('Observability service did not become ready');
  }

  async storage() {
    const es = this.elasticsearch;
    await this.wait(es, '/_cluster/health');
    await this.update(es, '/_security/user/kibana_system/_password', { password: this.state.kibanaPassword }, 'POST');
    await this.update(es, '/_security/role/pulse_ingest', {
      cluster: ['monitor'], indices: [{ names: ['pulse-logs-write', 'pulse-traces-write'], privileges: ['create_doc'] }],
    });
    await this.update(es, '/_security/user/pulse_ingest', { password: this.state.writerPassword, roles: ['pulse_ingest'] });
    for (const stream of ['logs', 'traces']) {
      const prefix = `pulse-${stream}`;
      await this.update(es, `/_ilm/policy/${prefix}`, { policy: { phases: {
        hot: { actions: { rollover: { max_primary_shard_size: '256mb', max_age: '1d' } } },
        delete: { min_age: '7d', actions: { delete: {} } },
      } } });
      const keyword = { type: 'keyword', ignore_above: 256 };
      const properties = Object.fromEntries(['service', 'level', 'event', 'method', 'route', 'traceId', 'spanId', 'parentSpanId', 'operationId', 'tenantId', 'connectionId', 'actorHash', 'errorId', 'fingerprint', 'code', 'errorType', 'operation', 'dependency', 'context', 'upstreamStatus', 'upstreamConnectSeconds', 'upstreamResponseSeconds', 'name'].map(key => [key, keyword]));
      Object.assign(properties, { '@timestamp': { type: 'date' }, statusCode: { type: 'integer' }, durationMs: { type: 'double' }, durationSeconds: { type: 'double' }, attempt: { type: 'long' }, affectedRows: { type: 'long' } });
      if (stream === 'logs') Object.assign(properties, { summary: keyword, failureSite: keyword, diagnosticMessage: { type: 'text' }, diagnosticStack: { type: 'text' } });
      await this.update(es, `/_index_template/${prefix}`, {
        index_patterns: [`${prefix}-*`], priority: 200,
        template: {
          settings: { number_of_shards: 1, number_of_replicas: 0, 'index.lifecycle.name': prefix, 'index.lifecycle.rollover_alias': `${prefix}-write` },
          mappings: { dynamic: false, properties },
        },
      });
      const alias = await this.send(es, `/_alias/${prefix}-write`);
      if (alias.status === 404) await this.update(es, `/${prefix}-000001`, { aliases: { [`${prefix}-write`]: { is_write_index: true } } });
      else if (alias.status !== 200) throw new Error('Unable to inspect the existing telemetry write alias');
      if (stream === 'logs') await this.update(es, `/${prefix}-*/_mapping`, { properties: { summary: keyword, failureSite: keyword, diagnosticMessage: { type: 'text' }, diagnosticStack: { type: 'text' } } });
    }
    console.log('Observability ingest role, write aliases and seven-day retention are configured.');
  }

  async dashboards() {
    const kibana = this.kibana;
    await this.wait(kibana, '/api/status');
    await this.update(kibana, '/api/security/role/pulse_observer', {
      elasticsearch: { cluster: [], indices: [{ names: ['pulse-logs-*', 'pulse-traces-*'], privileges: ['read', 'view_index_metadata'] }] },
      kibana: [{ base: ['read'], feature: {}, spaces: ['default'] }],
    });
    await this.update(this.elasticsearch, '/_security/user/pulse_observer', { password: this.state.observerPassword, roles: ['pulse_observer'] });
    const boundary = `peer-pulse-${randomUUID()}`;
    const objects = dashboardObjects().map(object => JSON.stringify(object)).join('\n') + '\n';
    const multipart = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="peer-pulse.ndjson"\r\nContent-Type: application/x-ndjson\r\n\r\n${objects}\r\n--${boundary}--\r\n`);
    const imported = await this.send(kibana, '/api/saved_objects/_import?overwrite=true', 'POST', multipart, `multipart/form-data; boundary=${boundary}`);
    if (imported.status !== 200 || imported.data.success !== true) throw new Error('PeerPulse dashboard import failed');
    console.log('Read-only operator access and PeerPulse dashboards are configured.');
  }
}

export async function bootstrapFromEnvironment() {
  const state = process.env.ELASTIC_PASSWORD ? {
    elasticPassword: process.env.ELASTIC_PASSWORD, writerPassword: process.env.LOGSTASH_WRITER_PASSWORD,
    kibanaPassword: process.env.KIBANA_SYSTEM_PASSWORD, observerPassword: process.env.OBSERVER_PASSWORD,
  } : JSON.parse(await readFile('.local/observability/state.json', 'utf8'));
  const ca = await readFile(process.env.OBSERVABILITY_CA_FILE ?? '.local/observability/ca.crt');
  const setup = new ObservabilityBootstrap(state, ca, process.env.ELASTICSEARCH_URL, process.env.KIBANA_URL);
  await setup.storage();
  if (!process.argv.includes('--storage-only')) await setup.dashboards();
}

// ConfigMap projections are symlinks; lexical argv paths differ from the real
// import URL. Node's entry-point flag also keeps library imports side-effect free.
if (import.meta.main) await bootstrapFromEnvironment();
