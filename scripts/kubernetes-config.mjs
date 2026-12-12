import { spawnSync } from 'node:child_process';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export function deploymentSettings({
  publicUrl = 'https://localhost:8443',
  namespace = 'peer-pulse',
  release = 'local',
  nodeIp = '127.0.0.1',
} = {}) {
  const url = new URL(publicUrl);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'localhost' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('The Kind profile requires an HTTPS localhost origin');
  for (const value of [namespace, release])
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(value) || value.endsWith('-'))
      throw new Error('Namespace and release must be short Kubernetes names');
  if (isIP(nodeIp) !== 4)
    throw new Error('The local media profile requires an explicit IPv4 address');
  return {
    publicUrl: url.origin,
    namespace,
    release,
    prefix: `${release}-peer-pulse`,
    nodeIp,
    httpsPort: Number(url.port || 443),
    tcpPort: 30881,
    udpPort: 30882,
    turnUdpPort: 30478,
    turnTlsPort: 30549,
  };
}

export function secretManifests(state, settings, files, certificate, privateKey) {
  const { namespace, prefix, release, publicUrl } = settings;
  const result = [];
  const add = (name, stringData, type = 'Opaque') =>
    result.push({
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: `peer-pulse-${name}`,
        namespace,
        labels: { 'app.kubernetes.io/instance': release, 'app.kubernetes.io/name': 'peer-pulse' },
      },
      type,
      stringData,
    });
  add('api', {
    DATABASE_URL: `postgresql://peerpulse_runtime:${state.runtimePassword}@${prefix}-postgres:5432/peerpulse`,
    REDIS_URL: `redis://:${state.redisPassword}@${prefix}-redis:6379`,
    SESSION_SECRET: state.sessionSecret,
    LIVEKIT_API_KEY: state.livekitKey,
    LIVEKIT_API_SECRET: state.livekitSecret,
    MEDIA_GATEWAY_SECRET: state.mediaGatewaySecret,
  });
  add('operator', {
    MIGRATION_DATABASE_URL: `postgresql://peerpulse_owner:${state.postgresPassword}@${prefix}-postgres:5432/peerpulse`,
    RUNTIME_DATABASE_ROLE: 'peerpulse_runtime',
  });
  add('postgres', {
    POSTGRES_PASSWORD: state.postgresPassword,
    POSTGRES_RUNTIME_PASSWORD: state.runtimePassword,
    KEYCLOAK_DB_PASSWORD: state.keycloakDbPassword,
  });
  add('redis', { 'redis.conf': files.redis, password: state.redisPassword });
  add('keycloak', {
    KC_DB_PASSWORD: state.keycloakDbPassword,
    KC_BOOTSTRAP_ADMIN_PASSWORD: state.keycloakAdminPassword,
  });
  const realms = {};
  for (const [name, definition] of Object.entries(files.realms)) {
    const realm = structuredClone(definition);
    realm.sslRequired = 'all';
    for (const client of realm.clients) {
      client.redirectUris = [`${publicUrl}/auth/${realm.realm}/callback`];
      client.webOrigins = [publicUrl];
      client.attributes['post.logout.redirect.uris'] = `${publicUrl}/t/${realm.realm}?signedOut=1`;
    }
    realms[name] = JSON.stringify(realm);
  }
  add('realms', realms);
  const seed = structuredClone(files.seed);
  for (const tenant of seed.tenants) tenant.issuer = `${publicUrl}/sso/realms/${tenant.slug}`;
  add('seed', { 'seed.json': JSON.stringify(seed) });
  const media = structuredClone(files.livekit);
  media.redis.address = `${prefix}-redis:6379`;
  Object.assign(media.rtc, {
    tcp_port: settings.tcpPort,
    udp_port: settings.udpPort,
    stun_servers: [`127.0.0.1:${settings.turnUdpPort}`],
  });
  Object.assign(media.turn, {
    // The Kind profile is IPv4. An IP URI also prevents an IPv6 relay allocation
    // from a dual-stack localhost DNS result; the leaf certificate has this IP SAN.
    domain: '127.0.0.1',
    udp_port: settings.turnUdpPort,
    tls_port: settings.turnTlsPort,
    cert_file: '/etc/turn/tls.crt',
    key_file: '/etc/turn/tls.key',
  });
  media.webhook.urls = [`http://${prefix}-api:3001/api/media/webhook`];
  add('livekit', { 'livekit.json': JSON.stringify(media) });
  add('media-proxy', { MEDIA_GATEWAY_SECRET: state.mediaGatewaySecret });
  add('tls', { 'tls.crt': certificate, 'tls.key': privateKey }, 'kubernetes.io/tls');
  return { apiVersion: 'v1', kind: 'List', items: result };
}

export async function configureKubernetes(options = {}) {
  const settings = deploymentSettings(options);
  const directory = resolve('.local/kubernetes');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const statePath = resolve(directory, 'deployment.json');
  let existing;
  try {
    existing = JSON.parse(await readFile(statePath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing && JSON.stringify(existing) !== JSON.stringify(settings))
    throw new Error(
      'Existing Kubernetes settings differ. Use their original namespace, release and origin.',
    );
  const privateFile = async (name, value) => {
    const path = resolve(directory, name);
    await writeFile(path, value, { mode: 0o600 });
    await chmod(path, 0o600);
  };
  const openssl = (args) => {
    const result = spawnSync('openssl', args, { cwd: directory, stdio: 'ignore' });
    if (result.error || result.status !== 0)
      throw new Error('Local certificate generation or validation failed');
  };
  const exists = async (name) => {
    try {
      await access(resolve(directory, name));
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const caExists = await exists('ca.crt');
  if (caExists !== (await exists('ca.key')))
    throw new Error(
      'Existing local CA is incomplete; restore its matching certificate and private key',
    );
  if (!caExists) {
    openssl([
      'req',
      '-x509',
      '-newkey',
      'rsa:3072',
      '-nodes',
      '-keyout',
      'ca.key',
      '-out',
      'ca.crt',
      '-sha256',
      '-days',
      '365',
      '-subj',
      '/CN=PeerPulse Local CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
    ]);
  }
  openssl(['x509', '-in', 'ca.crt', '-checkend', '86400', '-noout']);
  const certificateExists = await exists('tls.crt');
  if (certificateExists) openssl(['verify', '-CAfile', 'ca.crt', 'tls.crt']);
  const validHost =
    certificateExists &&
    spawnSync(
      'openssl',
      ['verify', '-CAfile', 'ca.crt', '-verify_hostname', 'turn.localhost', 'tls.crt'],
      { cwd: directory, stdio: 'ignore' },
    ).status === 0;
  if (!certificateExists || !validHost) {
    const keyExists = await exists('tls.key');
    openssl([
      'req',
      ...(keyExists
        ? ['-new', '-key', 'tls.key']
        : ['-newkey', 'rsa:3072', '-nodes', '-keyout', 'tls.key']),
      '-out',
      'tls.csr',
      '-subj',
      '/CN=localhost',
    ]);
    await privateFile(
      'certificate.ext',
      'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,DNS:turn.localhost,IP:127.0.0.1\n',
    );
    openssl([
      'x509',
      '-req',
      '-in',
      'tls.csr',
      '-CA',
      'ca.crt',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-out',
      'tls.crt',
      '-sha256',
      '-days',
      '365',
      '-extfile',
      'certificate.ext',
    ]);
  }
  openssl(['verify', '-CAfile', 'ca.crt', 'tls.crt']);
  openssl(['x509', '-in', 'tls.crt', '-checkend', '86400', '-noout']);
  for (const name of ['ca.key', 'tls.key', 'tls.crt', 'ca.crt'])
    await chmod(resolve(directory, name), 0o600);
  const read = (path) => readFile(resolve('.local/stack', path), 'utf8');
  const state = JSON.parse(await read('state.json'));
  const realms = Object.fromEntries(
    await Promise.all(
      state.tenants.map(async (tenant) => [
        `${tenant.slug}-realm.json`,
        JSON.parse(await read(`keycloak/${tenant.slug}-realm.json`)),
      ]),
    ),
  );
  const files = {
    realms,
    redis: await read('redis.conf'),
    seed: JSON.parse(await read('seed.json')),
    livekit: JSON.parse(await read('livekit.json')),
  };
  const manifests = secretManifests(
    state,
    settings,
    files,
    await readFile(resolve(directory, 'tls.crt'), 'utf8'),
    await readFile(resolve(directory, 'tls.key'), 'utf8'),
  );
  await privateFile('deployment.json', JSON.stringify(settings, null, 2) + '\n');
  await privateFile('secrets.json', JSON.stringify(manifests));
  await privateFile(
    'values.json',
    JSON.stringify(
      {
        publicUrl: settings.publicUrl,
        hostname: 'localhost',
        developmentSeed: true,
        livekit: {
          nodeIp: settings.nodeIp,
          tcpPort: settings.tcpPort,
          udpPort: settings.udpPort,
          turnUdpPort: settings.turnUdpPort,
          turnTlsPort: settings.turnTlsPort,
        },
      },
      null,
      2,
    ),
  );
  console.log(
    'Private Kubernetes configuration is ready in .local/kubernetes. No cluster or system trust store was changed.',
  );
  return settings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    options: {
      'public-url': { type: 'string' },
      namespace: { type: 'string' },
      release: { type: 'string' },
      'node-ip': { type: 'string' },
    },
  });
  await configureKubernetes({
    publicUrl: values['public-url'],
    namespace: values.namespace,
    release: values.release,
    nodeIp: values['node-ip'],
  });
}
