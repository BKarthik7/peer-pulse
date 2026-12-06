import { Inject, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { TokenVerifier } from 'livekit-server-sdk';
import { z } from 'zod';
import { AppConfiguration } from './configuration.js';
import { LoginSessionService } from './login-session.service.js';
import { MediaGatewayRepository } from './media-gateway.repository.js';
import { ApiError } from './errors.js';
import { uuidSchema } from './validation.js';

const denied = () => new ApiError('MEDIA_ACCESS_DENIED', 403, 'The media handshake is no longer authorized. Reconnect after signing in.');
const disabled = z.literal(false).optional();
const videoSchema = z.object({
  room: z.string(), roomJoin: z.literal(true), canSubscribe: z.literal(true),
  canPublish: z.boolean(), canPublishData: z.literal(false), canUpdateOwnMetadata: disabled,
  canPublishSources: z.array(z.enum(['camera', 'microphone', 'screen_share', 'screen_share_audio'])).max(4).default([]),
  roomCreate: disabled, roomList: disabled, roomRecord: disabled, roomAdmin: disabled,
  ingressAdmin: disabled, hidden: disabled, recorder: disabled, agent: disabled,
  canSubscribeMetrics: disabled, canManageAgentSession: disabled,
}).strict();

export interface MediaHandshake {
  secret?: string; token?: string; cookie?: string; origin?: string; path?: string; upgrade?: string;
}

@Injectable()
export class MediaGatewayService {
  private readonly verifier: TokenVerifier;
  constructor(@Inject(AppConfiguration) private readonly config: AppConfiguration, @Inject(LoginSessionService) private readonly sessions: LoginSessionService, @Inject(MediaGatewayRepository) private readonly repository: MediaGatewayRepository) {
    this.verifier = new TokenVerifier(config.livekitApiKey, config.livekitApiSecret);
  }

  async authorize(input: MediaHandshake): Promise<void> {
    const expected = Buffer.from(this.config.mediaGatewaySecret);
    const supplied = Buffer.from(input.secret ?? '');
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw denied();
    const websocket = /^\/media\/rtc(\/v1)?$/.test(input.path ?? '') && input.upgrade?.toLowerCase() === 'websocket';
    const validate = /^\/media\/rtc(\/v1)?\/validate$/.test(input.path ?? '') && !input.upgrade;
    if ((!websocket && !validate) || (websocket && input.origin !== this.config.publicUrl) || (input.origin !== undefined && input.origin !== this.config.publicUrl)) throw denied();
    if (!input.token || input.token.length > 16_384) throw denied();
    let claims;
    try {
      // Pin the algorithm in addition to SDK signature, issuer, nbf and required-exp verification.
      const header = JSON.parse(Buffer.from(input.token.split('.')[0]!, 'base64url').toString('utf8'));
      if (header.alg !== 'HS256' || header.crit !== undefined) throw denied();
      claims = await this.verifier.verify(input.token, 0);
    } catch { throw denied(); }
    const parsed = videoSchema.safeParse(claims.video);
    if (!parsed.success || claims.sip || claims.inference || claims.observability || claims.roomConfig || claims.roomPreset || (claims.kind && claims.kind !== 'standard')) throw denied();
    const video = parsed.data;
    const room = /^pp_([a-f0-9-]{36})_([a-f0-9-]{36})$/.exec(video.room);
    const identity = /^pc_([a-f0-9-]{36})$/.exec(claims.sub ?? '');
    const tenant = uuidSchema.safeParse(room?.[1]);
    const meeting = uuidSchema.safeParse(room?.[2]);
    const connection = uuidSchema.safeParse(identity?.[1]);
    // Source restrictions supersede canPublish in LiveKit; reject inconsistent profiles.
    if (!tenant.success || !meeting.success || !connection.success || video.canPublish !== (video.canPublishSources.length > 0)) throw denied();
    let authentication;
    try { authentication = await this.sessions.authenticate(tenant.data, this.sessions.tokenFromCookies(tenant.data, input.cookie)); }
    catch (error) { if (error instanceof ApiError && error.status < 500) throw denied(); throw error; }
    if (!await this.repository.allowed(authentication, meeting.data, connection.data, video.canPublishSources)) throw denied();
  }
}
