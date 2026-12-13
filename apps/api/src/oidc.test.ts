import 'reflect-metadata';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from './app.module.js';

type TokenFault = 'nonce' | 'audience' | 'issuer' | 'signature' | 'expiry';
interface ProviderCode { nonce: string; challenge: string; subject: string; fault?: TokenFault }

class TestIdentityProvider {
  readonly codes = new Map<string, ProviderCode>();
  readonly forwardedOrigins: Array<{ protocol: unknown; host: unknown; port: unknown }> = [];
  origin = '';
  untrustedJwks = false;
  private server!: Server;
  private keys!: Awaited<ReturnType<typeof generateKeyPair>>;
  private wrongKeys!: Awaited<ReturnType<typeof generateKeyPair>>;

  async start(): Promise<void> {
    this.keys = await generateKeyPair('RS256');
    this.wrongKeys = await generateKeyPair('RS256');
    this.server = createServer((request, response) => {
      this.handle(request, response).catch(() => {
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'provider_failure' }));
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('Provider port unavailable');
    this.origin = `http://127.0.0.1:${address.port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve()));
  }

  issue(authorization: URL, subject: string, fault?: TokenFault): string {
    const code = randomUUID();
    this.codes.set(code, { nonce: authorization.searchParams.get('nonce')!, challenge: authorization.searchParams.get('code_challenge')!, subject, fault });
    return code;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.forwardedOrigins.push({ protocol: request.headers['x-forwarded-proto'], host: request.headers['x-forwarded-host'], port: request.headers['x-forwarded-port'] });
    response.setHeader('content-type', 'application/json');
    if (request.url === '/.well-known/openid-configuration') {
      response.end(JSON.stringify({
        issuer: this.origin,
        authorization_endpoint: `${this.origin}/authorize`,
        token_endpoint: `${this.origin}/token`,
        jwks_uri: this.untrustedJwks ? 'http://169.254.169.254/jwks' : `${this.origin}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
      }));
      return;
    }
    if (request.url === '/jwks') {
      response.end(JSON.stringify({ keys: [{ ...await exportJWK(this.keys.publicKey), kid: 'test', use: 'sig', alg: 'RS256' }] }));
      return;
    }
    if (request.url !== '/token' || request.method !== 'POST') {
      response.writeHead(404).end('{}');
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const parameters = new URLSearchParams(Buffer.concat(chunks).toString());
    const code = this.codes.get(parameters.get('code') ?? '');
    this.codes.delete(parameters.get('code') ?? '');
    const challenge = createHash('sha256').update(parameters.get('code_verifier') ?? '').digest('base64url');
    if (!code || challenge !== code.challenge || parameters.get('client_id') !== 'peerpulse') {
      response.writeHead(400).end(JSON.stringify({ error: 'invalid_grant' }));
      return;
    }
    const jwt = await new SignJWT({ nonce: code.fault === 'nonce' ? 'wrong-nonce' : code.nonce, roles: ['admin'] })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setSubject(code.subject)
      .setIssuer(code.fault === 'issuer' ? `${this.origin}/wrong` : this.origin)
      .setAudience(code.fault === 'audience' ? 'wrong-client' : 'peerpulse')
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + (code.fault === 'expiry' ? -300 : 300))
      .sign(code.fault === 'signature' ? this.wrongKeys.privateKey : this.keys.privateKey);
    response.end(JSON.stringify({ token_type: 'Bearer', access_token: randomUUID(), expires_in: 300, id_token: jwt }));
  }
}

const provider = new TestIdentityProvider();
const tenantId = randomUUID();
const secondTenantId = randomUUID();
const userId = randomUUID();
const subject = randomUUID();
const slug = `oidc-${tenantId}`;
const secondSlug = `oidc-${secondTenantId}`;
let owner: Pool;
let app: INestApplication;
let apiUrl: string;

beforeAll(async () => {
  await provider.start();
  const databaseUrl = inject('databaseUrl');
  owner = new Pool({ connectionString: databaseUrl });
  await owner.query('INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES ($1,$2,$2,$3,$4),($5,$6,$6,$3,$4)', [tenantId, slug, provider.origin, 'peerpulse', secondTenantId, secondSlug]);
  await owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES ($1,$2,$3,$4)', [userId, provider.origin, subject, 'Teacher']);
  await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES ($1,$2,'teacher')", [tenantId, userId]);
  vi.stubEnv('DATABASE_URL', databaseUrl);
  vi.stubEnv('OIDC_ALLOWED_ORIGINS', provider.origin);
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  apiUrl = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
  await owner?.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[tenantId, secondTenantId]]);
  await owner?.query('DELETE FROM pulse.identities WHERE id=$1', [userId]);
  await owner?.end();
  await provider.stop();
  vi.unstubAllEnvs();
});

async function begin(returnTo?: string) {
  const response = await fetch(`${apiUrl}/auth/${slug}/start${returnTo === undefined ? '' : `?returnTo=${encodeURIComponent(returnTo)}`}`, { redirect: 'manual' });
  expect(response.status).toBe(302);
  expect(response.headers.get('set-cookie')).toContain('HttpOnly');
  const authorization = new URL(response.headers.get('location')!);
  const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
  return { authorization, cookie };
}

async function callback(authorization: URL, code: string, cookie?: string, tenantSlug = slug) {
  const query = new URLSearchParams({ code, state: authorization.searchParams.get('state')! });
  return fetch(`${apiUrl}/auth/${tenantSlug}/callback?${query}`, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
}

it('completes browser-bound PKCE authentication and uses the database role', async () => {
  const login = await begin();
  expect(login.authorization.searchParams.get('code_challenge_method')).toBe('S256');
  expect(login.authorization.searchParams.get('scope')).toContain('openid');
  const code = provider.issue(login.authorization, subject);
  const response = await callback(login.authorization, code, login.cookie);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/t/${slug}`);
  const sessionCookie = response.headers.getSetCookie().find(cookie => cookie.startsWith('pp-session-'))!.split(';')[0]!;
  const current = await fetch(`${apiUrl}/api/tenants/${tenantId}/auth/session`, { headers: { cookie: sessionCookie } });
  expect(current.status).toBe(200);
  expect((await current.json()).principal).toMatchObject({ tenantId, userId, role: 'teacher' });
  const replay = await callback(login.authorization, code, login.cookie);
  expect(replay.status).toBe(400);
});

it.each<TokenFault>(['nonce', 'audience', 'issuer', 'signature', 'expiry'])('rejects a token with invalid %s', async fault => {
  const login = await begin();
  const response = await callback(login.authorization, provider.issue(login.authorization, subject, fault), login.cookie);
  expect(response.status).toBe(401);
  expect((await response.json()).error.code).toBe('SSO_FAILED');
});

it('binds callbacks to the initiating browser and institution', async () => {
  const login = await begin();
  const code = provider.issue(login.authorization, subject);
  expect((await callback(login.authorization, code)).status).toBe(400);
  expect((await callback(login.authorization, code, login.cookie, secondSlug)).status).toBe(400);
  expect((await callback(login.authorization, code, login.cookie)).status).toBe(302);
});

it('rejects expired sign-in state before exchanging the authorization code', async () => {
  const login = await begin();
  await owner.query("UPDATE pulse.oidc_flows SET expires_at=now()-interval '1 second' WHERE tenant_id=$1", [tenantId]);
  const response = await callback(login.authorization, provider.issue(login.authorization, subject), login.cookie);
  expect(response.status).toBe(400);
});

it('requires an active membership after validating the identity', async () => {
  const login = await begin();
  const response = await callback(login.authorization, provider.issue(login.authorization, randomUUID()), login.cookie);
  expect(response.status).toBe(403);
  expect((await response.json()).error.code).toBe('MEMBERSHIP_REQUIRED');
});

it('rejects untrusted discovered endpoints before contacting them', async () => {
  provider.untrustedJwks = true;
  try {
    const response = await fetch(`${apiUrl}/auth/${slug}/start`, { redirect: 'manual' });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('SSO_CONFIGURATION_INVALID');
  } finally {
    provider.untrustedJwks = false;
  }
});

it('binds a safe session destination to its OIDC flow and rejects redirect escapes', async () => {
  const sessionId = randomUUID();
  const path = `/t/${slug}/sessions/${sessionId}`;
  const login = await begin(path);
  const response = await callback(login.authorization, provider.issue(login.authorization, subject), login.cookie);
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(path);
  for (const returnTo of ['https://elsewhere.test', '//elsewhere.test', `/t/${secondSlug}`, `/t/${slug}/sessions/../other`, `${path}?next=elsewhere`, `/t/${slug}/sessions/%2F%2Felsewhere`]) {
    const denied = await fetch(`${apiUrl}/auth/${slug}/start?${new URLSearchParams({ returnTo })}`, { redirect: 'manual' });
    expect(denied.status).toBe(400);
    expect((await denied.json()).error.code).toBe('INVALID_RETURN_PATH');
  }
});

it('allows only same-institution class and project destinations after sign-in', async () => {
  const id = randomUUID();
  for (const path of [
    `/t/${slug}/people`, `/t/${slug}/classes/${id}`,
    `/t/${slug}/classes/${id}/roster`, `/t/${slug}/classes/${id}/teachers`,
    `/t/${slug}/projects/${id}`, `/t/${slug}/projects/${id}/teams`,
    `/t/${slug}/projects/${id}/rubric`,
  ]) {
    const login = await begin(path);
    expect(login.authorization.searchParams.get('state')).toBeTruthy();
  }
  for (const path of [
    `/t/${slug}/classes/${id}/rubric`, `/t/${slug}/projects/${id}/roster`,
    `/t/${slug}/classes/${id}?next=evil`, `/t/${secondSlug}/projects/${id}`,
  ]) {
    const denied = await fetch(`${apiUrl}/auth/${slug}/start?${new URLSearchParams({ returnTo: path })}`, { redirect: 'manual' });
    expect(denied.status).toBe(400);
  }
});

it('uses an internal transport origin without accepting a changed signed issuer', async () => {
  const mappedProvider = new TestIdentityProvider();
  await mappedProvider.start();
  const internal = mappedProvider.origin;
  mappedProvider.origin = 'https://canonical-sso.invalid:65534';
  const mappedTenant = randomUUID();
  const mappedSlug = `mapped-${mappedTenant}`;
  const mappedUser = randomUUID();
  const mappedSubject = randomUUID();
  let mappedApp: INestApplication | undefined;
  try {
    await owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Mapped institution',$3,'peerpulse')", [mappedTenant, mappedSlug, mappedProvider.origin]);
    await owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,'Mapped teacher')", [mappedUser, mappedProvider.origin, mappedSubject]);
    await owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,'teacher')", [mappedTenant, mappedUser]);
    vi.stubEnv('OIDC_ALLOWED_ORIGINS', mappedProvider.origin);
    vi.stubEnv('OIDC_INTERNAL_ORIGINS', JSON.stringify({ [mappedProvider.origin]: internal }));
    mappedApp = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
    await mappedApp.listen(0, '127.0.0.1');
    const url = await mappedApp.getUrl();
    for (const fault of [undefined, 'issuer'] as const) {
      const start = await fetch(`${url}/auth/${mappedSlug}/start`, { redirect: 'manual' });
      expect(start.status).toBe(302);
      const authorization = new URL(start.headers.get('location')!);
      expect(authorization.origin).toBe(mappedProvider.origin);
      const code = mappedProvider.issue(authorization, mappedSubject, fault);
      const query = new URLSearchParams({ code, state: authorization.searchParams.get('state')! });
      const response = await fetch(`${url}/auth/${mappedSlug}/callback?${query}`, { redirect: 'manual', headers: { cookie: start.headers.get('set-cookie')!.split(';')[0]! } });
      expect(response.status).toBe(fault ? 401 : 302);
      if (!fault) expect(response.headers.get('set-cookie')).toContain('HttpOnly');
    }
    expect(mappedProvider.forwardedOrigins.length).toBeGreaterThan(0);
    expect(mappedProvider.forwardedOrigins.every(value => value.protocol === 'https' && value.host === 'canonical-sso.invalid:65534' && value.port === '65534')).toBe(true);
  } finally {
    await mappedApp?.close();
    await mappedProvider.stop();
    await owner.query('DELETE FROM pulse.tenants WHERE id=$1', [mappedTenant]);
    await owner.query('DELETE FROM pulse.identities WHERE id=$1', [mappedUser]);
    vi.stubEnv('OIDC_ALLOWED_ORIGINS', provider.origin);
    vi.stubEnv('OIDC_INTERNAL_ORIGINS', '{}');
  }
});
