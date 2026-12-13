import { Inject, Injectable } from '@nestjs/common';
import * as oidc from 'openid-client';
import type { Principal } from '@peer-pulse/contracts';
import { StructuredLogger } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { TenantRepository } from './tenant.repository.js';
import { OidcFlowRepository } from './oidc.repository.js';
import { ApiError } from './errors.js';
import { hashToken, randomToken } from './security.js';
import { uuidSchema } from './validation.js';
import type { tenants } from './schema.js';

type SsoTenant = typeof tenants.$inferSelect;

@Injectable()
export class OidcService {
  constructor(
    @Inject(AppConfiguration) private readonly config: AppConfiguration,
    @Inject(TenantRepository) private readonly tenants: TenantRepository,
    @Inject(OidcFlowRepository) private readonly flows: OidcFlowRepository,
    @Inject(StructuredLogger) private readonly logger: StructuredLogger,
  ) {}

  async describeTenant(slug: string): Promise<{ id: string; name: string; slug: string }> {
    const tenant = await this.tenant(slug);
    return { id: tenant.id, name: tenant.name, slug: tenant.slug };
  }

  async logoutUrl(slug: string): Promise<string | null> {
    const tenant = await this.tenant(slug);
    const provider = await this.provider(tenant);
    const endpoint = provider.serverMetadata().end_session_endpoint;
    if (!endpoint) return null;
    const url = this.trustedUrl(endpoint);
    url.searchParams.set('client_id', tenant.oidcClientId);
    url.searchParams.set('post_logout_redirect_uri',
      `${this.config.publicUrl}/t/${encodeURIComponent(slug)}?signedOut=1`);
    return url.href;
  }

  cookieName(state: string): string {
    return `${this.config.production ? '__Host-' : ''}pp-oidc-${hashToken(state).slice(0, 16)}`;
  }

  async begin(slug: string, returnTo?: unknown): Promise<{ url: string; state: string; browserToken: string }> {
    const tenant = await this.tenant(slug);
    const returnPath = this.returnPath(slug, returnTo);
    const provider = await this.provider(tenant);
    const state = randomToken();
    const browserToken = randomToken();
    const nonce = randomToken();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(provider, {
      redirect_uri: this.callbackUrl(slug),
      scope: 'openid profile',
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: 'S256',
      response_type: 'code',
    });
    await this.flows.create({ tenantId: tenant.id, state, browserToken, nonce, codeVerifier, issuer: tenant.oidcIssuer, clientId: tenant.oidcClientId, returnPath });
    return { url: url.href, state, browserToken };
  }

  async finish(slug: string, currentUrl: URL, browserToken?: string): Promise<{ principal: Principal; returnPath: string }> {
    const state = currentUrl.searchParams.get('state');
    if (!state || !/^[a-zA-Z0-9_-]{32,128}$/.test(state) || !browserToken) {
      throw new ApiError('SSO_STATE_INVALID', 400, 'The sign-in request is missing or expired. Start sign-in again.');
    }
    const tenant = await this.tenant(slug);
    const flow = await this.flows.consume(tenant.id, state, browserToken);
    if (!flow || flow.issuer !== tenant.oidcIssuer || flow.clientId !== tenant.oidcClientId) {
      throw new ApiError('SSO_STATE_INVALID', 400, 'The sign-in request is missing or expired. Start sign-in again.');
    }
    const provider = await this.provider(tenant);
    let subject: string;
    try {
      const tokens = await oidc.authorizationCodeGrant(provider, currentUrl, {
        expectedState: state,
        expectedNonce: flow.nonce,
        pkceCodeVerifier: flow.codeVerifier,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('Provider omitted subject');
      subject = claims.sub;
    } catch (error) {
      this.logger.failure(error, { dependency: 'oidc', tenantId: tenant.id });
      throw new ApiError('SSO_FAILED', 401, 'The identity provider response could not be verified. Start sign-in again.');
    }
    const principal = await this.tenants.principal(tenant.id, tenant.oidcIssuer, subject);
    if (!principal) throw new ApiError('MEMBERSHIP_REQUIRED', 403, 'An active institution membership is required.');
    this.logger.info('identity.authenticated', { tenantId: principal.tenantId });
    return { principal, returnPath: this.returnPath(slug, flow.returnPath ?? undefined) };
  }

  private callbackUrl(slug: string): string {
    return `${this.config.publicUrl}/auth/${encodeURIComponent(slug)}/callback`;
  }

  private returnPath(slug: string, value: unknown): string {
    const base = `/t/${slug}`;
    if (value === undefined || value === base) return base;
    if (value === `${base}/people`) return value;
    if (typeof value === 'string') {
      const match = /^\/t\/[^/]+\/(classes|projects|sessions)\/([^/]+)(?:\/(roster|teachers|teams|rubric))?$/.exec(value);
      if (match && value.startsWith(`${base}/`)) {
        const [, resource, rawId, section] = match;
        const parsed = uuidSchema.safeParse(rawId);
        const allowed = !section ||
          (resource === 'classes' && ['roster', 'teachers'].includes(section)) ||
          (resource === 'projects' && ['teams', 'rubric'].includes(section));
        if (parsed.success && allowed && (resource !== 'sessions' || !section)) return value;
      }
    }
    throw new ApiError('INVALID_RETURN_PATH', 400, 'Sign-in can return only to a page in this institution.');
  }

  private async tenant(slug: string): Promise<SsoTenant> {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new ApiError('TENANT_NOT_FOUND', 404, 'The institution was not found.');
    const tenant = await this.tenants.findBySlug(slug);
    if (!tenant) throw new ApiError('TENANT_NOT_FOUND', 404, 'The institution was not found.');
    return tenant;
  }

  private trustedUrl(value: string): URL {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ApiError('SSO_CONFIGURATION_INVALID', 503, 'The institution identity provider is not configured correctly.');
    }
    if (!this.config.oidcAllowedOrigins.includes(url.origin) || url.username || url.password || (this.config.production && url.protocol !== 'https:')) {
      throw new ApiError('SSO_CONFIGURATION_INVALID', 503, 'The institution identity provider is not configured correctly.');
    }
    return url;
  }

  private async provider(tenant: SsoTenant): Promise<oidc.Configuration> {
    const issuer = this.trustedUrl(tenant.oidcIssuer);
    try {
      const provider = await oidc.discovery(issuer, tenant.oidcClientId, undefined, oidc.None(), {
        timeout: 5,
        execute: [
          ...(this.config.production ? [] : [oidc.allowInsecureRequests]),
          oidc.enableNonRepudiationChecks,
        ],
        [oidc.customFetch]: (url, options) => {
          const canonical = this.trustedUrl(url);
          const transport = this.transportUrl(url);
          const headers = new Headers(options.headers);
          if (transport.origin !== canonical.origin) {
            // The explicit private mapping is a trusted reverse-proxy hop. Keep
            // the public TLS context for providers enforcing HTTPS behind it.
            headers.set('x-forwarded-proto', canonical.protocol.slice(0, -1));
            headers.set('x-forwarded-host', canonical.host);
            headers.set('x-forwarded-port', canonical.port || (canonical.protocol === 'https:' ? '443' : '80'));
          }
          return fetch(transport, {
            ...options, headers,
            body: options.body instanceof Uint8Array ? new Uint8Array(options.body).buffer : options.body,
            redirect: 'manual',
          });
        },
      });
      const metadata = provider.serverMetadata();
      for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri]) {
        if (!endpoint) throw new Error('Required OIDC endpoint missing');
        this.trustedUrl(endpoint);
      }
      return provider;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.logger.failure(error, { dependency: 'oidc', tenantId: tenant.id });
      throw new ApiError('SSO_UNAVAILABLE', 503, 'The institution identity provider is unavailable. Try again shortly.');
    }
  }

  private transportUrl(value: string): URL {
    const url = this.trustedUrl(value);
    const internal = this.config.oidcInternalOrigins[url.origin];
    if (internal) {
      const target = new URL(internal);
      // Replacing only the origin preserves canonical metadata and signed issuer checks.
      // Assigning host/protocol also keeps a leading // path from escaping the target.
      url.protocol = target.protocol;
      url.host = target.host;
      url.port = target.port;
    }
    return url;
  }
}
