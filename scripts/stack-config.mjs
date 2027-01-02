import { randomBytes, randomUUID } from 'node:crypto';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: { 'public-url': { type: 'string' }, 'keycloak-url': { type: 'string' } },
});
const directory = resolve('.local/stack');
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
const stateFile = resolve(directory, 'state.json');
const exists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
const secret = () => randomBytes(36).toString('base64url');
const origin = (value) => {
  const url = new URL(value);
  if (
    url.protocol !== 'http:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error(
      'Use a loopback HTTP origin without credentials or a path. TLS belongs to the deployment charts.',
    );
  if (!['localhost', '127.0.0.1'].includes(url.hostname))
    throw new Error(
      'The development stack binds to loopback. Use deployment charts for other hosts.',
    );
  return url.origin;
};
let state;
if (await exists(stateFile)) {
  state = JSON.parse(await readFile(stateFile, 'utf8'));
  if (state.version !== 1) throw new Error('Unsupported existing local configuration version');
  if (
    (values['public-url'] && origin(values['public-url']) !== state.publicUrl) ||
    (values['keycloak-url'] && origin(values['keycloak-url']) !== state.keycloakUrl)
  )
    throw new Error(
      'Existing stack origins differ. Reuse its configuration or create a separate development project.',
    );
} else {
  state = {
    version: 1,
    publicUrl: origin(values['public-url'] ?? 'http://localhost:5173'),
    keycloakUrl: origin(values['keycloak-url'] ?? 'http://localhost:8080'),
    postgresPassword: secret(),
    runtimePassword: secret(),
    keycloakDbPassword: secret(),
    redisPassword: secret(),
    sessionSecret: secret(),
    livekitKey: `pp-${randomUUID()}`,
    livekitSecret: secret(),
    mediaGatewaySecret: secret(),
    keycloakAdminPassword: secret(),
    tenants: ['northlab', 'southlab'].map((slug) => ({
      id: randomUUID(),
      slug,
      name: `${slug === 'northlab' ? 'NorthLab' : 'SouthLab'} · Local demo`,
      users: [
        { username: 'admin', role: 'admin', displayName: 'Administrator' },
        { username: 'lab', role: 'lab_instructor', displayName: 'Lab instructor' },
        { username: 'teacher', role: 'teacher', displayName: 'Teacher' },
        { username: 'presenter', role: 'peer', displayName: 'Presenter' },
        { username: 'peer1', role: 'peer', displayName: 'Peer One' },
        { username: 'peer2', role: 'peer', displayName: 'Peer Two' },
      ].map((user) => ({ ...user, subject: randomUUID(), password: secret() })),
    })),
  };
  await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
}
if (!state.mediaGatewaySecret) {
  state.mediaGatewaySecret = secret();
  await writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}
const write = async (name, content, mode = 0o644) => {
  const path = resolve(directory, name);
  if (!path.startsWith(directory + '/'))
    throw new Error('Configuration output must remain inside the local stack directory');
  await writeFile(path, content, { mode });
  await chmod(path, mode);
};
const env = (entries) =>
  Object.entries(entries)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n';
await mkdir(resolve(directory, 'keycloak'), { recursive: true, mode: 0o755 });
await chmod(resolve(directory, 'keycloak'), 0o755);
const seed = { tenants: [] };
let credentials = 'PeerPulse local development accounts. Keep this file private.\n\n';
credentials += `Keycloak operator: ${state.keycloakUrl}/admin\nUsername: operator\nPassword: ${state.keycloakAdminPassword}\n\n`;
for (const tenant of state.tenants) {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(tenant.slug))
    throw new Error('Invalid local institution slug');
  const issuer = `${state.keycloakUrl}/realms/${tenant.slug}`;
  seed.tenants.push({
    id: tenant.id,
    slug: tenant.slug,
    name: tenant.name,
    issuer,
    clientId: 'peerpulse',
    members: tenant.users.map((user) => ({
      subject: user.subject,
      displayName: user.displayName,
      role: user.role,
    })),
  });
  const realm = {
    realm: tenant.slug,
    enabled: true,
    displayName: tenant.name,
    sslRequired: 'none',
    registrationAllowed: false,
    resetPasswordAllowed: false,
    rememberMe: false,
    clients: [
      {
        clientId: 'peerpulse',
        enabled: true,
        protocol: 'openid-connect',
        publicClient: true,
        standardFlowEnabled: true,
        directAccessGrantsEnabled: false,
        serviceAccountsEnabled: false,
        fullScopeAllowed: false,
        redirectUris: [`${state.publicUrl}/auth/${tenant.slug}/callback`],
        webOrigins: [state.publicUrl],
        attributes: {
          'pkce.code.challenge.method': 'S256',
          'post.logout.redirect.uris': `${state.publicUrl}/t/${tenant.slug}?signedOut=1`,
        },
      },
    ],
    users: tenant.users.map((user) => ({
      id: user.subject,
      username: user.username,
      enabled: true,
      firstName: user.displayName,
      lastName: 'Local demo',
      email: `${user.username}@${tenant.slug}.example.test`,
      emailVerified: true,
      requiredActions: [],
      credentials: [{ type: 'password', value: user.password, temporary: false }],
    })),
  };
  await write(`keycloak/${tenant.slug}-realm.json`, JSON.stringify(realm, null, 2) + '\n');
  credentials += `${tenant.name}: ${state.publicUrl}/t/${tenant.slug}\n${tenant.users.map((user) => `${user.username} (${user.role}): ${user.password}`).join('\n')}\n\n`;
  await write(
    `roster-${tenant.slug}.csv`,
    'subject,display_name\n' +
      tenant.users
        .filter((user) => user.role === 'peer')
        .map((user) => `${user.subject},${user.displayName}`)
        .join('\n') +
      '\n',
    0o600,
  );
}
await write('seed.json', JSON.stringify(seed, null, 2) + '\n');
await write('accounts.txt', credentials, 0o600);
await write(
  'redis.conf',
  `bind 0.0.0.0\nprotected-mode yes\nport 6379\nrequirepass ${state.redisPassword}\nappendonly yes\nappendfsync everysec\nmaxmemory 256mb\nmaxmemory-policy noeviction\n`,
);
const livekit = {
  port: 7880,
  prometheus_port: 6789,
  keys: { [state.livekitKey]: state.livekitSecret },
  redis: { address: 'redis:6379', password: state.redisPassword },
  room: { max_participants: 500, empty_timeout: 120, departure_timeout: 30 },
  rtc: {
    tcp_port: 7881,
    udp_port: 7882,
    use_external_ip: false,
    // Docker forwards the host's loopback ports to the container's network interface.
    // Gathering container-loopback candidates as well rewrites distinct sockets to
    // the same advertised address, allowing ICE to select an unreachable socket.
    enable_loopback_candidate: false,
    // The embedded TURN server reaches the SFU through its actual local address.
    advertise_internal_ip: true,
    stun_servers: ['127.0.0.1:3478'],
  },
  turn: { enabled: true, udp_port: 3478, domain: 'localhost', allow_restricted_peer_cidrs: ['__PEERPULSE_MEDIA_LOCAL_IP__/32'] },
  webhook: { api_key: state.livekitKey, urls: ['http://api:3001/api/media/webhook'] },
  logging: { level: 'warn' },
};
await write('livekit.json', JSON.stringify(livekit, null, 2) + '\n');
await write(
  'livekit.host.json',
  JSON.stringify(
    {
      ...livekit,
      webhook: { ...livekit.webhook, urls: ['http://host.docker.internal:3001/api/media/webhook'] },
    },
    null,
    2,
  ) + '\n',
);
const app = {
  NODE_ENV: 'development',
  PORT: 3001,
  PUBLIC_URL: state.publicUrl,
  DATABASE_URL: `postgresql://peerpulse_runtime:${state.runtimePassword}@127.0.0.1:5432/peerpulse`,
  REDIS_URL: `redis://:${state.redisPassword}@127.0.0.1:6379`,
  SESSION_SECRET: state.sessionSecret,
  LOG_LEVEL: 'info',
  OIDC_ALLOWED_ORIGINS: state.keycloakUrl,
  OIDC_INTERNAL_ORIGINS: '{}',
  LIVEKIT_URL: 'http://127.0.0.1:7883',
  LIVEKIT_PUBLIC_URL: `${state.publicUrl.replace('http:', 'ws:')}/media`,
  LIVEKIT_API_KEY: state.livekitKey,
  LIVEKIT_API_SECRET: state.livekitSecret,
  MEDIA_GATEWAY_SECRET: state.mediaGatewaySecret,
};
await write('application.env', env(app), 0o600);
await write(
  'operator.env',
  env({
    MIGRATION_DATABASE_URL: `postgresql://peerpulse_owner:${state.postgresPassword}@127.0.0.1:5432/peerpulse`,
    RUNTIME_DATABASE_ROLE: 'peerpulse_runtime',
  }),
  0o600,
);
await write(
  'compose.env',
  env({
    PUBLIC_URL: state.publicUrl,
    KEYCLOAK_PUBLIC_URL: state.keycloakUrl,
    WEB_PORT: new URL(state.publicUrl).port || 80,
    KEYCLOAK_PORT: new URL(state.keycloakUrl).port || 80,
    POSTGRES_PASSWORD: state.postgresPassword,
    POSTGRES_RUNTIME_PASSWORD: state.runtimePassword,
    KEYCLOAK_DB_PASSWORD: state.keycloakDbPassword,
    REDIS_PASSWORD: state.redisPassword,
    SESSION_SECRET: state.sessionSecret,
    LIVEKIT_API_KEY: state.livekitKey,
    LIVEKIT_API_SECRET: state.livekitSecret,
    LIVEKIT_PUBLIC_URL: `${state.publicUrl.replace('http:', 'ws:')}/media`,
    MEDIA_GATEWAY_SECRET: state.mediaGatewaySecret,
    KEYCLOAK_ADMIN_PASSWORD: state.keycloakAdminPassword,
    OIDC_INTERNAL_ORIGINS: JSON.stringify({ [state.keycloakUrl]: 'http://keycloak:8080' }),
  }),
  0o600,
);
if (!(await exists('.env'))) await writeFile('.env', env(app), { mode: 0o600, flag: 'wx' });
console.log(
  'Local stack configuration is ready in .local/stack. Account credentials are in its private accounts.txt file.',
);
