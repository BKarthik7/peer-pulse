import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from './cluster.mjs';
import { configureObservability } from './observability-config.mjs';

const namespace = 'peer-pulse-observability';

export async function observabilitySecrets(state, applicationNamespace, directory = resolve('.local/observability')) {
  if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(applicationNamespace)) throw new Error('Invalid application namespace');
  const items = [];
  const add = (target, name, stringData, type = 'Opaque') => items.push({ apiVersion: 'v1', kind: 'Secret', metadata: { name, namespace: target }, type, stringData });
  const ca = await readFile(resolve(directory, 'ca.crt'), 'utf8');
  add(namespace, 'pulse-observability-elasticsearch', { ELASTIC_PASSWORD: state.elasticPassword });
  add(namespace, 'pulse-observability-logstash', { LOGSTASH_WRITER_PASSWORD: state.writerPassword, TELEMETRY_SECRET: state.telemetrySecret });
  add(namespace, 'pulse-observability-kibana', {
    KIBANA_SYSTEM_PASSWORD: state.kibanaPassword, KIBANA_ENCRYPTION_KEY: state.encryptionKey,
    KIBANA_SECURITY_KEY: state.securityKey, KIBANA_REPORTING_KEY: state.reportingKey,
  });
  add(namespace, 'pulse-observability-operator', {
    ELASTIC_PASSWORD: state.elasticPassword, LOGSTASH_WRITER_PASSWORD: state.writerPassword,
    KIBANA_SYSTEM_PASSWORD: state.kibanaPassword, OBSERVER_PASSWORD: state.observerPassword,
  });
  add(namespace, 'pulse-observability-telemetry', { TELEMETRY_SECRET: state.telemetrySecret });
  add(namespace, 'pulse-observability-ca', { 'ca.crt': ca });
  for (const component of ['elasticsearch', 'logstash', 'kibana']) add(namespace, `pulse-observability-${component}-tls`, {
    'tls.crt': await readFile(resolve(directory, component, 'tls.crt'), 'utf8'),
    'tls.key': await readFile(resolve(directory, component, 'tls.key'), 'utf8'),
  }, 'kubernetes.io/tls');
  add(applicationNamespace, 'peer-pulse-telemetry', { TELEMETRY_SECRET: state.telemetrySecret });
  add(applicationNamespace, 'peer-pulse-observability-ca', { 'ca.crt': ca });
  return { apiVersion: 'v1', kind: 'List', items };
}

export async function installObservability(deployment, { sampleRatio = 0.25 } = {}) {
  const { settings, kubectl, helm } = deployment;
  const cluster = /^kind-([a-z][a-z0-9-]{0,51})$/.exec(deployment.context)?.[1];
  if (!cluster) throw new Error('The local observability installer requires its explicit Kind context');
  await run('docker', ['build', '-f', 'deploy/Dockerfile.logstash', '-t', 'peer-pulse-logstash:local', '.']);
  await run(resolve('.local/bin/kind'), ['load', 'docker-image', '--name', cluster, 'peer-pulse-logstash:local']);
  const state = await configureObservability();
  if (process.env.GITHUB_ACTIONS) for (const value of Object.values(state)) if (typeof value === 'string') console.log(`::add-mask::${value}`);
  await kubectl(['get', 'deployment', `${settings.prefix}-api`, '-n', settings.namespace], { capture: true });
  await kubectl(['apply', '-f', '-'], { input: JSON.stringify({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: namespace } }) });
  await kubectl(['apply', '-f', '-'], { input: JSON.stringify(await observabilitySecrets(state, settings.namespace)), sensitive: true });
  await helm(['upgrade', '--install', 'telemetry', 'deploy/observability', '--namespace', namespace,
    '--set-string', `application.namespace=${settings.namespace}`, '--set-string', `application.release=${settings.release}`, '--set-string', `application.service=${settings.prefix}-api`,
    '--wait', '--wait-for-jobs', '--timeout', '15m']);
  const override = resolve('.local/observability/application-values.json');
  await writeFile(override, JSON.stringify({ observability: { enabled: true, namespace, sampleRatio } }), { mode: 0o600 });
  await helm(['upgrade', settings.release, 'deploy/helm/peer-pulse', '--namespace', settings.namespace,
    '-f', '.local/kubernetes/values.json', '-f', override, '--wait', '--wait-for-jobs', '--timeout', '10m']);
  console.log('Private Kubernetes logs, traces and metrics are enabled. Use kubectl port-forward for operator dashboards.');
  return { namespace, state };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const settings = JSON.parse(await readFile('.local/kubernetes/deployment.json', 'utf8'));
  const kubeconfig = resolve('.local/kubernetes/kubeconfig');
  const context = (await run(resolve('.local/bin/kubectl'), ['--kubeconfig', kubeconfig, 'config', 'current-context'], { capture: true })).trim();
  const kubectl = (args, options) => run(resolve('.local/bin/kubectl'), ['--kubeconfig', kubeconfig, '--context', context, ...args], options);
  const helm = (args, options) => run(resolve('.local/bin/helm'), ['--kubeconfig', kubeconfig, '--kube-context', context, ...args], options);
  await installObservability({ settings, kubectl, helm, kubeconfig, context });
}
