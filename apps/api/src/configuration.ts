import { Injectable } from '@nestjs/common';

/** Immutable process configuration. Request and tenant state belong to operations. */
@Injectable()
export class AppConfiguration {
  readonly port: number;
  readonly production: boolean;
  readonly publicUrl: string;
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly sessionSecret: string;
  readonly logLevel: string;
  readonly sensitiveLogMessages: boolean;
  readonly oidcAllowedOrigins: readonly string[];
  readonly oidcInternalOrigins: Readonly<Record<string, string>>;
  readonly outboxWorkerEnabled: boolean;
  readonly realtimeEnabled: boolean;
  readonly livekitUrl: string;
  readonly livekitPublicUrl: string;
  readonly livekitApiKey: string;
  readonly livekitApiSecret: string;
  readonly mediaGatewaySecret: string;
  readonly telemetryEndpoint?: string;
  readonly telemetrySecret: string;
  readonly telemetrySampleRatio: number;

  constructor(environment: NodeJS.ProcessEnv = process.env) {
    const mode = environment.NODE_ENV ?? 'development';
    if (!['development', 'test', 'production'].includes(mode)) {
      throw new Error('NODE_ENV must be development, test, or production');
    }
    this.production = mode === 'production';
    const workerEnabled = environment.OUTBOX_WORKER_ENABLED ?? (mode === 'test' ? 'false' : 'true');
    if (!['true', 'false'].includes(workerEnabled)) throw new Error('OUTBOX_WORKER_ENABLED must be true or false');
    this.outboxWorkerEnabled = workerEnabled === 'true';
    const realtimeEnabled = environment.REALTIME_ENABLED ?? (mode === 'test' ? 'false' : 'true');
    if (!['true', 'false'].includes(realtimeEnabled)) throw new Error('REALTIME_ENABLED must be true or false');
    this.realtimeEnabled = realtimeEnabled === 'true';
    this.port = Number(environment.PORT ?? 3001);
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      throw new Error('PORT must be an integer between 1 and 65535');
    }
    const publicUrl = this.url(environment, 'PUBLIC_URL', 'http://localhost:5173', ['http:', 'https:']);
    if (publicUrl.username || publicUrl.password) throw new Error('PUBLIC_URL must omit credentials');
    if (this.production && publicUrl.protocol !== 'https:') {
      throw new Error('PUBLIC_URL must use HTTPS in production');
    }
    this.publicUrl = publicUrl.origin;
    this.databaseUrl = this.url(environment, 'DATABASE_URL', 'postgresql://peerpulse:development@localhost:5432/peerpulse', ['postgres:', 'postgresql:']).href;
    this.redisUrl = this.url(environment, 'REDIS_URL', 'redis://localhost:6379', ['redis:', 'rediss:']).href;
    const mediaControl = this.url(environment, 'LIVEKIT_URL', 'http://127.0.0.1:7880', ['http:', 'https:']);
    const mediaPublic = this.url(environment, 'LIVEKIT_PUBLIC_URL', 'ws://localhost:7880', ['ws:', 'wss:']);
    if (mediaControl.username || mediaControl.password || mediaPublic.username || mediaPublic.password || mediaControl.search || mediaPublic.search || mediaControl.hash || mediaPublic.hash) throw new Error('LiveKit URLs must omit credentials, queries, and fragments');
    if (this.production && mediaPublic.protocol !== 'wss:') throw new Error('LIVEKIT_PUBLIC_URL must use WSS in production');
    this.livekitUrl = mediaControl.href;
    this.livekitPublicUrl = mediaPublic.href;
    this.livekitApiKey = this.value(environment, 'LIVEKIT_API_KEY', 'devkey');
    this.livekitApiSecret = this.value(environment, 'LIVEKIT_API_SECRET', 'development-only-livekit-secret-change-before-deployment');
    if (this.livekitApiKey.trim().length < 3 || this.livekitApiSecret.length < 32 || (this.production && this.livekitApiSecret.includes('development'))) throw new Error('LiveKit needs an API key and a deployment-specific secret of at least 32 characters');
    this.sessionSecret = this.value(environment, 'SESSION_SECRET', 'development-only-secret-change-before-deployment');
    if (this.sessionSecret.length < 32 || (this.production && this.sessionSecret.includes('development'))) {
      throw new Error('SESSION_SECRET must contain at least 32 characters and use a deployment-specific value');
    }
    this.logLevel = environment.LOG_LEVEL ?? 'info';
    if (!['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'].includes(this.logLevel)) {
      throw new Error('LOG_LEVEL is invalid');
    }
    const sensitiveLogMessages = environment.SENSITIVE_LOG_MESSAGES ?? 'false';
    if (!['true', 'false'].includes(sensitiveLogMessages)) throw new Error('SENSITIVE_LOG_MESSAGES must be true or false');
    if (this.production && sensitiveLogMessages === 'true') throw new Error('SENSITIVE_LOG_MESSAGES is limited to local development');
    this.sensitiveLogMessages = sensitiveLogMessages === 'true';
    try {
      const origins = this.value(environment, 'OIDC_ALLOWED_ORIGINS', 'http://localhost:8080,http://keycloak:8080').split(',').map(value => new URL(value.trim()));
      if (origins.some(url => !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || (this.production && url.protocol !== 'https:'))) {
        throw new Error('Invalid origin');
      }
      this.oidcAllowedOrigins = Object.freeze(origins.map(url => url.origin));
    } catch {
      throw new Error('OIDC_ALLOWED_ORIGINS must list valid trusted provider origins');
    }
    try {
      const mapping: unknown = JSON.parse(environment.OIDC_INTERNAL_ORIGINS ?? '{}');
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('Invalid mapping');
      this.oidcInternalOrigins = Object.freeze(Object.fromEntries(Object.entries(mapping).map(([publicValue, internalValue]) => {
        if (typeof internalValue !== 'string') throw new Error('Invalid target');
        const source = new URL(publicValue);
        const target = new URL(internalValue);
        if (!this.oidcAllowedOrigins.includes(source.origin) || [source, target].some(url => !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)) throw new Error('Invalid origin');
        return [source.origin, target.origin];
      })));
    } catch {
      throw new Error('OIDC_INTERNAL_ORIGINS must map trusted public origins to explicit internal HTTP origins');
    }
    this.mediaGatewaySecret = this.value(environment, 'MEDIA_GATEWAY_SECRET', '');
    if (this.mediaGatewaySecret && !/^[A-Za-z0-9_-]{43,128}$/.test(this.mediaGatewaySecret)) throw new Error('MEDIA_GATEWAY_SECRET must be a deployment-specific base64url secret of at least 43 characters');
    this.telemetrySecret = environment.TELEMETRY_SECRET ?? '';
    if (this.telemetrySecret && !/^[A-Za-z0-9_-]{43,128}$/.test(this.telemetrySecret)) throw new Error('TELEMETRY_SECRET must contain at least 43 base64url characters');
    if (environment.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) {
      const endpoint = new URL(environment.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
      if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/v1/traces') throw new Error('The OTLP endpoint must be an explicit HTTP(S) /v1/traces URL without credentials or queries');
      if (!this.telemetrySecret) throw new Error('OTLP export requires TELEMETRY_SECRET');
      this.telemetryEndpoint = endpoint.href;
    }
    this.telemetrySampleRatio = Number(environment.OTEL_TRACES_SAMPLE_RATIO ?? '0.25');
    if (!Number.isFinite(this.telemetrySampleRatio) || this.telemetrySampleRatio < 0 || this.telemetrySampleRatio > 1) throw new Error('OTEL_TRACES_SAMPLE_RATIO must be between zero and one');
    Object.freeze(this);
  }

  private value(environment: NodeJS.ProcessEnv, name: string, developmentDefault: string): string {
    const value = environment[name];
    if (this.production && !value?.trim()) throw new Error(`${name} is required in production`);
    return value ?? developmentDefault;
  }

  private url(environment: NodeJS.ProcessEnv, name: string, developmentDefault: string, protocols: string[]): URL {
    let url: URL;
    try {
      url = new URL(this.value(environment, name, developmentDefault));
    } catch {
      throw new Error(`${name} must be a valid URL`);
    }
    if (!protocols.includes(url.protocol)) throw new Error(`${name} uses an unsupported protocol`);
    return url;
  }
}
