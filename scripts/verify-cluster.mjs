import assert from 'node:assert/strict';
import { access, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { connect as connectTls } from 'node:tls';
import { resolve } from 'node:path';
import { clusterUp, run } from './cluster.mjs';
import { runBrowserRecovery } from './browser-recovery.mjs';
import { waitPublicReady } from './public-readiness.mjs';
import { checkRollingTraffic } from './check-rollout.mjs';
import { backupCluster } from './backup-cluster.mjs';
import { verifyRestore } from './verify-restore.mjs';
import { verifyKibanaUi } from './verify-kibana-ui.mjs';
import { checkMediaLogs } from './check-media-logs.mjs';
import { installObservability, verifyClusterTelemetry } from './observability-cluster.mjs';

const cluster = `peer-pulse-verify-${process.pid}`;
const kind = resolve('.local/bin/kind');
const kubectlBin = resolve('.local/bin/kubectl');
const existing = (await run(kind, ['get', 'clusters'], { capture: true })).trim().split('\n');
assert(!existing.includes(cluster), 'Validation must never reuse an existing cluster');
let deployment;
let trustedNickname;
let trustDatabase;
try {
  deployment = await clusterUp({ cluster, skipBuild: true });
  const { settings, kubectl } = deployment;
  const select = (component) =>
    `app.kubernetes.io/instance=${settings.release},app.kubernetes.io/component=${component}`;
  const pods = async (component) =>
    JSON.parse(
      await kubectl(
        ['get', 'pods', '-n', settings.namespace, '-l', select(component), '-o', 'json'],
        { capture: true },
      ),
    ).items;
  const webPods = await pods('web');
  const web = webPods[0].metadata.name;
  const api = await pods('api');
  assert.equal(api.length, 2, 'The installation must run two stateless API replicas');
  for (const pod of api) {
    await kubectl([
      'exec',
      '-n',
      settings.namespace,
      pod.metadata.name,
      '--',
      'node',
      '-e',
      `fetch('http://${settings.prefix}-livekit:7880',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))`,
    ]);
    assert(
      !pod.spec.containers[0].envFrom.some(
        (source) => source.secretRef?.name === 'peer-pulse-operator',
      ),
      'API pods must never receive migration credentials',
    );
  }
  for (const pod of webPods) await kubectl([
    'exec',
    '-n',
    settings.namespace,
    pod.metadata.name,
    '--',
    'wget',
    '-q',
    '-T',
    '3',
    '-O',
    '/dev/null',
    `http://${settings.prefix}-api:3001/api/ready`,
  ]);
  let denied = false;
  try {
    await kubectl([
      'exec',
      '-n',
      settings.namespace,
      web,
      '--',
      'wget',
      '-q',
      '-T',
      '3',
      '-O',
      '/dev/null',
      `http://${settings.prefix}-livekit:7880`,
    ]);
  } catch {
    denied = true;
  }
  assert(denied, 'Calico must block raw SFU signaling from a web pod');
  const service = JSON.parse(
    await kubectl(
      ['get', 'service', `${settings.prefix}-livekit`, '-n', settings.namespace, '-o', 'json'],
      { capture: true },
    ),
  );
  assert.equal(service.spec.type, 'ClusterIP');
  assert(service.spec.ports.every((port) => !port.nodePort));
  if (process.env.GITHUB_ACTIONS === 'true') {
    // Chromium M146+ defaults to XDG data storage, preserving an existing legacy DB.
    let trustPath = resolve(
      process.env.XDG_DATA_HOME ?? resolve(homedir(), '.local/share'),
      'pki/nssdb',
    );
    try {
      await access(resolve(homedir(), '.pki/nssdb'));
      trustPath = resolve(homedir(), '.pki/nssdb');
    } catch {}
    trustDatabase = `sql:${trustPath}`;
    await mkdir(trustPath, { recursive: true });
    let initialized = false;
    try {
      await access(resolve(trustPath, 'cert9.db'));
      initialized = true;
    } catch {}
    if (!initialized) await run('certutil', ['-N', '--empty-password', '-d', trustDatabase]);
    trustedNickname = cluster;
    await run('certutil', [
      '-A',
      '-d',
      trustDatabase,
      '-n',
      trustedNickname,
      '-t',
      'C,,',
      '-i',
      '.local/kubernetes/ca.crt',
    ]);
  }
  const turnCa = await readFile('.local/kubernetes/ca.crt');
  await new Promise((accept, reject) => {
    const connection = connectTls(
      { host: '127.0.0.1', port: 443, ca: turnCa },
      () => {
        connection.end();
        accept();
      },
    );
    connection.setTimeout(5000, () =>
      connection.destroy(new Error('TURN/TLS listener probe timed out')),
    );
    connection.once('error', reject);
  });
  console.log('TURN/TLS listener certificate and hostname verified with the deployment CA.');
  const env = {
    STACK_PUBLIC_URL: settings.publicUrl,
    STACK_KEYCLOAK_URL: `${settings.publicUrl}/sso`,
    NODE_EXTRA_CA_CERTS: resolve('.local/kubernetes/ca.crt'),
    STACK_MEDIA_RELAY: '0',
  };
  await runBrowserRecovery(env, async phase => {
    const ca = await readFile('.local/kubernetes/ca.crt');
    if (phase === 1) {
      await checkRollingTraffic(settings.publicUrl, ca, async () => {
        await kubectl(['rollout', 'restart', 'deployment', `${settings.prefix}-api`, '-n', settings.namespace]);
        await kubectl(['rollout', 'status', 'deployment', `${settings.prefix}-api`, '-n', settings.namespace, '--timeout=60s']);
      });
      return;
    }
    const gatewaySelector = `peer-pulse.io/gateway=${settings.release}`;
    const gatewayPods = JSON.parse(await kubectl(['get', 'pods', '-n', settings.namespace, '-l', gatewaySelector, '-o', 'json'], { capture: true })).items;
    assert(gatewayPods.length > 0, 'The isolated verification cluster must have gateway pods to restart');
    const started = performance.now();
    // This cluster was created exclusively by this verifier. Replacing all gateway pods
    // has an expected interruption; ordinary rolling upgrades remain strict.
    await kubectl(['delete', 'pods', '-n', settings.namespace, ...gatewayPods.map(pod => pod.metadata.name), '--wait=true', '--timeout=45s']);
    const statuses = await waitPublicReady(settings.publicUrl, ca);
    console.log(`Gateway restart recovered public HTTPS in ${((performance.now() - started) / 1000).toFixed(1)}s: ${JSON.stringify(statuses)}`);
  });
  await run(process.execPath, ['tests/stack-browser.mjs'], {
    env: { ...env, STACK_MEDIA_RELAY: '1', STACK_MEDIA_RELAY_TLS: '1' },
  });
  const backup = await backupCluster(deployment);
  await checkMediaLogs(
    settings.publicUrl,
    async () => {
      const application = await kubectl(
        [
          'logs',
          '-n',
          settings.namespace,
          '-l',
          `app.kubernetes.io/instance=${settings.release}`,
          '--all-containers',
          '--prefix',
          '--tail=100',
          '--max-log-requests=20',
        ],
        { capture: true },
      );
      const gateway = await kubectl(
        [
          'logs',
          '-n',
          settings.namespace,
          '-l',
          `peer-pulse.io/gateway=${settings.release}`,
          '--all-containers',
          '--prefix',
          '--tail=100',
          '--max-log-requests=5',
        ],
        { capture: true },
      );
      return application + gateway;
    },
    await readFile('.local/kubernetes/ca.crt'),
  );
  const listing = await kubectl(
    [
      'exec',
      '-i',
      '-n',
      settings.namespace,
      `${settings.prefix}-postgres-0`,
      '--',
      'pg_restore',
      '--list',
    ],
    { input: await readFile(resolve(backup, 'peerpulse.dump')), capture: true },
  );
  assert(
    listing.includes('TABLE DATA pulse evaluation_submissions'),
    'The actual backup must contain persisted evaluations',
  );
  await verifyRestore(deployment, backup);
  const observability = await installObservability(deployment, { sampleRatio: 1 });
  await verifyClusterTelemetry(deployment);
  await verifyKibanaUi(deployment, observability.state, trustDatabase);
  console.log(
    'Kubernetes SSO, tenant workflows, private signaling, direct screen playback and TURN/TLS playback passed.',
  );
} catch (error) {
  console.error(
    'Kubernetes validation failed; collecting workload status and sanitized service logs.',
  );
  if (deployment) {
    const diagnostics = args => deployment.kubectl(args).catch(() => {});
    try {
      await diagnostics([
        'get',
        'pods,services,pvc,jobs',
        '-n',
        deployment.settings.namespace,
        '-o',
        'wide',
      ]);
      await diagnostics([
        'logs',
        '-n',
        deployment.settings.namespace,
        '-l',
        `app.kubernetes.io/instance=${deployment.settings.release}`,
        '--all-containers',
        '--prefix',
        '--tail=60',
        '--max-log-requests=20',
      ]);
      await diagnostics([
        'logs',
        '-n',
        deployment.settings.namespace,
        '-l',
        `peer-pulse.io/gateway=${deployment.settings.release}`,
        '--all-containers',
        '--prefix',
        '--tail=100',
        '--max-log-requests=5',
      ]);
      await diagnostics([
        'get',
        'gateway,httproute,endpointslices',
        '-n',
        deployment.settings.namespace,
        '-o',
        'yaml',
      ]);
      await diagnostics([
        'get',
        'pods,pvc,jobs',
        '-n',
        'peer-pulse-observability',
      ]);
      await diagnostics([
        'get',
        'events',
        '-n',
        'peer-pulse-observability',
        '--sort-by=.lastTimestamp',
      ]);
      await diagnostics([
        'logs',
        '-n',
        'peer-pulse-observability',
        '-l',
        'app.kubernetes.io/instance=telemetry',
        '--all-containers',
        '--prefix',
        '--tail=60',
        '--max-log-requests=12',
      ]);
      await diagnostics([
        'get',
        'events',
        '-n',
        deployment.settings.namespace,
        '--sort-by=.lastTimestamp',
      ]);
    } catch {}
  } else {
    try {
      await run(kubectlBin, [
        '--kubeconfig',
        '.local/kubernetes/kubeconfig',
        '--context',
        `kind-${cluster}`,
        'get',
        'pods',
        '-A',
        '-o',
        'wide',
      ]);
      await run(kubectlBin, [
        '--kubeconfig',
        '.local/kubernetes/kubeconfig',
        '--context',
        `kind-${cluster}`,
        'get',
        'events',
        '-A',
        '--sort-by=.lastTimestamp',
      ]);
      const settings = JSON.parse(await readFile('.local/kubernetes/deployment.json', 'utf8'));
      await run(kubectlBin, [
        '--kubeconfig',
        '.local/kubernetes/kubeconfig',
        '--context',
        `kind-${cluster}`,
        'logs',
        '-n',
        settings.namespace,
        '-l',
        `app.kubernetes.io/instance=${settings.release}`,
        '--all-containers',
        '--prefix',
        '--tail=60',
        '--max-log-requests=20',
      ]);
    } catch {}
  }
  console.error(error instanceof Error ? error.message : 'Cluster validation failed');
  process.exitCode = 1;
} finally {
  if (trustedNickname) {
    try {
      await run('certutil', ['-D', '-d', trustDatabase, '-n', trustedNickname]);
    } catch {
      process.exitCode = 1;
    }
  }
  // Only this newly created validation cluster is disposable. Developer clusters/PVCs are untouched.
  try {
    await run(kind, ['delete', 'cluster', '--name', cluster]);
  } catch {
    process.exitCode = 1;
  }
}
