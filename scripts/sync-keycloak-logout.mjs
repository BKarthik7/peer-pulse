import { readFile } from 'node:fs/promises';

const state = JSON.parse(await readFile('.local/stack/state.json', 'utf8'));
const base = new URL(state.keycloakUrl);
if (base.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(base.hostname))
  throw new Error('Local Keycloak synchronization requires a loopback origin');

const tokenResponse = await fetch(new URL('/realms/master/protocol/openid-connect/token', base), {
  method: 'POST',
  body: new URLSearchParams({
    grant_type: 'password', client_id: 'admin-cli', username: 'operator',
    password: state.keycloakAdminPassword,
  }),
  signal: AbortSignal.timeout(10_000),
});
if (!tokenResponse.ok) throw new Error('Could not authenticate local Keycloak operator');
const { access_token: token } = await tokenResponse.json();
const headers = { authorization: `Bearer ${token}` };

for (const tenant of state.tenants) {
  const url = new URL(`/admin/realms/${encodeURIComponent(tenant.slug)}/clients`, base);
  url.searchParams.set('clientId', 'peerpulse');
  const listed = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!listed.ok) throw new Error(`Could not inspect ${tenant.slug} Keycloak client`);
  const clients = await listed.json();
  const client = clients.find((candidate) => candidate.clientId === 'peerpulse');
  if (!client) throw new Error(`Missing ${tenant.slug} Keycloak client`);
  const destination = `${state.publicUrl}/t/${tenant.slug}?signedOut=1`;
  if (client.attributes?.['post.logout.redirect.uris'] === destination) continue;
  const update = await fetch(new URL(`/admin/realms/${encodeURIComponent(tenant.slug)}/clients/${encodeURIComponent(client.id)}`, base), {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ...client, attributes: { ...client.attributes, 'post.logout.redirect.uris': destination } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!update.ok) throw new Error(`Could not update ${tenant.slug} Keycloak logout destination`);
}
console.log('Local Keycloak post-logout destinations are current.');
