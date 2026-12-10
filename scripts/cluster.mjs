import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { configureKubernetes } from './kubernetes-config.mjs';
import { waitPublicReady } from './public-readiness.mjs';

export const infrastructure = Object.freeze({
  node: 'kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed',
  calico:
    'oci://quay.io/calico/charts/tigera-operator@sha256:231c7ddd68f3005b5e6ada5c690756972b3b928040d5c5972651a1d84d9a8bd3',
  calicoCrds:
    'oci://quay.io/calico/charts/crd.projectcalico.org.v1@sha256:d8ac331dca0947b4940d6931d99b5c56495f1ff35ef5e84ead675df658c94b0a',
  gateway:
    'oci://ghcr.io/nginx/charts/nginx-gateway-fabric@sha256:19f88a22ba70b651fe0f32357133dab2640e0bb8d8a1a4e68be0ef5168d1d1d3',
  gatewayApiUrl:
    'https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.0/standard-install.yaml',
  gatewayApiSha: '4e2602c4cbe1afbc394d86f4ac6522e1a5263b01133bba1e40a6d1a549e753a1',
});

export function run(command, args, { input, capture = false, sensitive = false, env = {} } = {}) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: [
        input === undefined ? 'ignore' : 'pipe',
        capture ? 'pipe' : 'inherit',
        sensitive ? 'pipe' : 'inherit',
      ],
    });
    const chunks = [];
    if (capture) child.stdout.on('data', (chunk) => chunks.push(chunk));
    // Do not repeat a Secret body from a server/client diagnostic.
    if (sensitive) child.stderr.on('data', () => {});
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0
        ? accept(Buffer.concat(chunks).toString('utf8'))
        : reject(new Error(`${command} exited with status ${code}`)),
    );
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

export async function clusterUp({ cluster = 'peer-pulse', skipBuild = false, ...options } = {}) {
  if (!/^[a-z][a-z0-9-]{0,51}$/.test(cluster)) throw new Error('Invalid local cluster name');
  await run(process.execPath, ['scripts/stack-config.mjs']);
  const settings = await configureKubernetes(options);
  const bin = (name) => resolve('.local/bin', name);
  for (const name of ['kind', 'kubectl', 'helm']) await access(bin(name));
  const kubeconfig = resolve('.local/kubernetes/kubeconfig');
  const context = `kind-${cluster}`;
  const kube = [...['--kubeconfig', kubeconfig, '--context', context]];
  const kubectl = (args, options) => run(bin('kubectl'), [...kube, ...args], options);
  const helm = (args, options) =>
    run(bin('helm'), ['--kubeconfig', kubeconfig, '--kube-context', context, ...args], options);
  const existing = (await run(bin('kind'), ['get', 'clusters'], { capture: true }))
    .trim()
    .split('\n');
  if (!existing.includes(cluster)) {
    const mappings = [
      {
        containerPort: 30443,
        hostPort: settings.httpsPort,
        protocol: 'TCP',
        listenAddress: '127.0.0.1',
      },
    ];
    for (const [port, protocol] of [
      [settings.tcpPort, 'TCP'],
      [settings.udpPort, 'UDP'],
      [settings.turnUdpPort, 'UDP'],
      [settings.turnTlsPort, 'TCP'],
    ])
      // Embedded LiveKit always advertises TURN/TLS on 443, independent of its listener.
      mappings.push({
        containerPort: port,
        hostPort: port === settings.turnTlsPort ? 443 : port,
        protocol,
        listenAddress: '127.0.0.1',
      });
    const config = {
      kind: 'Cluster',
      apiVersion: 'kind.x-k8s.io/v1alpha4',
      networking: {
        apiServerAddress: '127.0.0.1',
        disableDefaultCNI: true,
        podSubnet: '192.168.0.0/16',
        kubeProxyMode: 'iptables',
      },
      nodes: [{ role: 'control-plane', extraPortMappings: mappings }],
    };
    const path = resolve('.local/kubernetes/kind.json');
    await writeFile(path, JSON.stringify(config));
    await run(bin('kind'), [
      'create',
      'cluster',
      '--name',
      cluster,
      '--image',
      infrastructure.node,
      '--config',
      path,
      '--kubeconfig',
      kubeconfig,
    ]);
  } else {
    await run(bin('kind'), ['export', 'kubeconfig', '--name', cluster, '--kubeconfig', kubeconfig]);
  }
  await chmod(kubeconfig, 0o600);
  const apply = (input, sensitive = false) =>
    kubectl(['apply', '--server-side', '--field-manager=peer-pulse-bootstrap', '-f', '-'], {
      input,
      sensitive,
    });
  await apply(
    await helm(['template', 'calico-crds', infrastructure.calicoCrds], { capture: true }),
  );
  await kubectl([
    'wait',
    '--for=condition=Established',
    'crd/felixconfigurations.crd.projectcalico.org',
    '--timeout=60s',
  ]);
  await apply(
    JSON.stringify({
      apiVersion: 'crd.projectcalico.org/v1',
      kind: 'FelixConfiguration',
      metadata: { name: 'default' },
      spec: { usageReportingEnabled: false },
    }),
  );
  await helm([
    'upgrade',
    '--install',
    'calico',
    infrastructure.calico,
    '--namespace',
    'tigera-operator',
    '--create-namespace',
    '-f',
    'deploy/kubernetes/calico-values.yaml',
    '--wait',
    '--timeout',
    '7m',
  ]);
  await kubectl(['wait', '--for=condition=Ready', 'nodes', '--all', '--timeout=180s']);
  const gatewayApi = resolve('.local/kubernetes/gateway-api.yaml');
  await run('curl', [
    '--fail',
    '--silent',
    '--show-error',
    '--location',
    '--retry',
    '3',
    '--output',
    gatewayApi,
    infrastructure.gatewayApiUrl,
  ]);
  if (
    createHash('sha256')
      .update(await readFile(gatewayApi))
      .digest('hex') !== infrastructure.gatewayApiSha
  )
    throw new Error('Gateway API CRD checksum mismatch');
  await kubectl([
    'apply',
    '--server-side',
    '--field-manager=peer-pulse-bootstrap',
    '-f',
    gatewayApi,
  ]);
  await apply(await helm(['show', 'crds', infrastructure.gateway], { capture: true }));
  await helm([
    'upgrade',
    '--install',
    'ngf',
    infrastructure.gateway,
    '--namespace',
    'nginx-gateway',
    '--create-namespace',
    '-f',
    'deploy/kubernetes/gateway-values.yaml',
    '--skip-crds',
    '--wait',
    '--timeout',
    '5m',
  ]);
  await apply(
    JSON.stringify({
      apiVersion: 'v1',
      kind: 'Namespace',
      metadata: {
        name: settings.namespace,
        labels: { 'pod-security.kubernetes.io/enforce': 'baseline' },
      },
    }),
  );
  await apply(await readFile('.local/kubernetes/secrets.json', 'utf8'), true);
  if (!skipBuild)
    await run('docker', [
      'compose',
      '--env-file',
      '.local/stack/compose.env',
      'build',
      'api',
      'web',
      'media-proxy',
      'keycloak',
      'livekit',
    ]);
  await run('docker', [
    'build',
    '-f',
    'deploy/Dockerfile.keycloak',
    '--build-arg',
    'KEYCLOAK_HTTP_RELATIVE_PATH=/sso',
    '-t',
    'peer-pulse-keycloak-kubernetes:local',
    '.',
  ]);
  await run(bin('kind'), [
    'load',
    'docker-image',
    '--name',
    cluster,
    'peer-pulse-api:local',
    'peer-pulse-web:local',
    'peer-pulse-media-proxy:local',
    'peer-pulse-keycloak-kubernetes:local',
    'peer-pulse-livekit:local',
  ]);
  await helm(['lint', 'deploy/helm/peer-pulse', '-f', '.local/kubernetes/values.json']);
  await helm([
    'upgrade',
    '--install',
    settings.release,
    'deploy/helm/peer-pulse',
    '--namespace',
    settings.namespace,
    '-f',
    '.local/kubernetes/values.json',
    '--wait',
    '--wait-for-jobs',
    '--timeout',
    '10m',
  ]);
  await kubectl([
    'wait',
    '--namespace',
    settings.namespace,
    '--for=condition=Programmed',
    `gateway/${settings.prefix}`,
    '--timeout=120s',
  ]);
  const statuses = await waitPublicReady(settings.publicUrl, await readFile('.local/kubernetes/ca.crt'));
  console.log(`Public HTTPS startup gate passed: ${JSON.stringify(statuses)}`);
  console.log(
    `PeerPulse is deployed at ${settings.publicUrl}. Local CA: .local/kubernetes/ca.crt. Credentials remain in .local/stack/accounts.txt.`,
  );
  return { settings, kubeconfig, context, kubectl, helm };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      name: { type: 'string' },
      'skip-build': { type: 'boolean' },
      'public-url': { type: 'string' },
      namespace: { type: 'string' },
      release: { type: 'string' },
    },
  });
  await clusterUp({
    cluster: values.name,
    skipBuild: values['skip-build'],
    publicUrl: values['public-url'],
    namespace: values.namespace,
    release: values.release,
  });
}
