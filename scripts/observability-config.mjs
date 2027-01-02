import { execFile } from 'node:child_process';
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execute = promisify(execFile);
const exists = async path => { try { await access(path); return true; } catch { return false; } };
const privateWrite = (path, content) => writeFile(path, content, { mode: 0o600 });
const openssl = async args => { await execute('openssl', args, { maxBuffer: 1024 * 1024 }); };

/** Provision once; repeated configuration preserves credentials and CA trust. */
export async function configureObservability(directory = resolve('.local/observability')) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const statePath = resolve(directory, 'state.json');
  let state;
  if (await exists(statePath)) state = JSON.parse(await readFile(statePath, 'utf8'));
  else {
    const secret = () => randomBytes(36).toString('base64url');
    state = {
      version: 1,
      elasticPassword: secret(), writerPassword: secret(), kibanaPassword: secret(),
      observerPassword: secret(), telemetrySecret: secret(), encryptionKey: secret(),
      securityKey: secret(), reportingKey: secret(),
    };
    await writeFile(statePath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  }
  if (state.version !== 1 || ['elasticPassword', 'writerPassword', 'kibanaPassword', 'observerPassword', 'telemetrySecret', 'encryptionKey', 'securityKey', 'reportingKey'].some(key => !/^[A-Za-z0-9_-]{48}$/.test(state[key] ?? ''))) throw new Error('Invalid existing observability credentials; preserve and inspect the private configuration');
  if (!state.grafanaPassword) {
    state.grafanaPassword = randomBytes(36).toString('base64url');
    await privateWrite(statePath, JSON.stringify(state, null, 2) + '\n');
  }
  if (!/^[A-Za-z0-9_-]{48}$/.test(state.grafanaPassword)) throw new Error('Invalid Grafana credential in private observability configuration');
  await chmod(statePath, 0o600);
  const caKey = resolve(directory, 'ca.key');
  const caCert = resolve(directory, 'ca.crt');
  const hasKey = await exists(caKey);
  const hasCert = await exists(caCert);
  if (hasKey !== hasCert) throw new Error('Incomplete observability CA; restore the matching CA files instead of replacing trust');
  if (!hasKey) {
    await openssl(['req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-sha256', '-days', '3650', '-subj', '/CN=PeerPulse private observability CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', caKey, '-out', caCert]);
  }
  await chmod(caKey, 0o600);
  await chmod(caCert, 0o644);
  for (const name of ['elasticsearch', 'logstash', 'kibana']) {
    const target = resolve(directory, name);
    await mkdir(target, { recursive: true, mode: 0o700 });
    await chmod(target, 0o700);
    const key = resolve(target, 'tls.key');
    const cert = resolve(target, 'tls.crt');
    const hasLeaf = await exists(cert);
    if (hasLeaf !== await exists(key)) throw new Error('Incomplete observability leaf certificate; restore matching files');
    const names = [name, `${name}.peer-pulse-observability.svc`, `${name}.peer-pulse-observability.svc.cluster.local`, 'localhost'];
    const prior = hasLeaf ? new X509Certificate(await readFile(cert)) : undefined;
    if (prior && Date.parse(prior.validTo) <= Date.now()) throw new Error('Observability certificate needs deliberate renewal');
    if (!prior || names.some(host => !prior.checkHost(host))) {
      const request = resolve(target, 'request.csr');
      const extensions = resolve(target, 'extensions.cnf');
      if (!hasLeaf) await openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', key]);
      await openssl(['req', '-new', '-key', key, '-subj', `/CN=${name}`, '-out', request]);
      await privateWrite(extensions, `subjectAltName=${names.map(host => `DNS:${host}`).join(',')},IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth${name === 'elasticsearch' ? ',clientAuth' : ''}\n`);
      await openssl(['x509', '-req', '-in', request, '-CA', caCert, '-CAkey', caKey, '-set_serial', `0x${randomBytes(16).toString('hex')}`, '-days', '365', '-sha256', '-extfile', extensions, '-out', cert]);
    }
    const certificate = new X509Certificate(await readFile(cert));
    if (!certificate.checkHost(name) || Date.parse(certificate.validTo) <= Date.now()) throw new Error('Observability certificate needs deliberate renewal');
    if (!certificate.checkPrivateKey(createPrivateKey(await readFile(key)))) throw new Error('Observability certificate and private key do not match');
    await openssl(['verify', '-CAfile', caCert, '-verify_hostname', name, cert]);
    await chmod(key, 0o600);
    await chmod(cert, 0o644);
  }
  const env = {
    ELASTIC_PASSWORD: state.elasticPassword,
    LOGSTASH_WRITER_PASSWORD: state.writerPassword,
    KIBANA_SYSTEM_PASSWORD: state.kibanaPassword,
    OBSERVER_PASSWORD: state.observerPassword,
    TELEMETRY_SECRET: state.telemetrySecret,
    KIBANA_ENCRYPTION_KEY: state.encryptionKey,
    KIBANA_SECURITY_KEY: state.securityKey,
    KIBANA_REPORTING_KEY: state.reportingKey,
    GRAFANA_ADMIN_PASSWORD: state.grafanaPassword,
  };
  await privateWrite(resolve(directory, 'compose.env'), Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
  await privateWrite(resolve(directory, 'prometheus.token'), state.telemetrySecret);
  return state;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await configureObservability();
  console.log('Private observability credentials and TLS certificates are ready.');
}
