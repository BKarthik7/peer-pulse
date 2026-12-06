import { Inject, Injectable, Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import { createHmac, randomUUID } from 'node:crypto';
import { StructuredLogger, createLogContext, currentLogContext, withLogContext } from '@peer-pulse/logging';
import { AuthorizationModule } from './authorization.js';
import { AppConfiguration } from './configuration.js';
import { LoginSessionService, type SessionAuthentication } from './login-session.service.js';
import { MeetingModule } from './meeting.controller.js';
import { MeetingRepository } from './meeting.repository.js';
import { RedisModule } from './redis.service.js';
import { RealtimeBus, type RealtimeEvent } from './realtime-bus.js';
import { PresenceService } from './presence.service.js';
import { ApiError } from './errors.js';
import { parseInput, uuidSchema } from './validation.js';

interface LiveContext {
  tenantId: string; sessionId: string; token: string; authentication: SessionAuthentication;
  log: ReturnType<typeof createLogContext>;
  initial: unknown;
}
const handshake = z.object({ tenantId: uuidSchema, sessionId: uuidSchema, csrfToken: z.string().length(43) }).strict();
const syncInput = z.object({ knownRevision: z.number().int().min(0).optional() }).strict();
type Acknowledge = (result: unknown) => void;

@Injectable()
export class RealtimeGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private server?: Server;
  private timer?: ReturnType<typeof setTimeout>;
  private checking?: Promise<void>;
  private stopped = false;
  private readonly pending = new Set<Promise<void>>();

  constructor(@Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost, @Inject(AppConfiguration) private readonly config: AppConfiguration, @Inject(LoginSessionService) private readonly sessions: LoginSessionService, @Inject(MeetingRepository) private readonly meetings: MeetingRepository, @Inject(RealtimeBus) private readonly bus: RealtimeBus, @Inject(PresenceService) private readonly presence: PresenceService, @Inject(StructuredLogger) private readonly logger: StructuredLogger) {}

  onApplicationBootstrap(): void {
    if (!this.config.realtimeEnabled) return;
    this.server = new Server(this.adapter.httpAdapter.getHttpServer(), {
      path: '/live/socket.io', transports: ['websocket'], maxHttpBufferSize: 16_384,
      allowRequest: (request, callback) => callback(null, request.headers.origin === this.config.publicUrl),
      pingInterval: 20_000, pingTimeout: 10_000, connectTimeout: 5000,
    });
    this.bus.on('event', (event: RealtimeEvent) => this.fanout(event));
    this.bus.on('unavailable', () => {
      for (const socket of this.server!.sockets.sockets.values()) this.disconnect(socket, 'DEPENDENCY_UNAVAILABLE');
    });
    this.track(this.bus.start());
    this.server.use((socket, next) => {
      this.track(this.authenticate(socket).then(() => next(), error => {
        const failure = new Error('The live session connection could not be authorized.') as Error & { data: unknown };
        failure.data = this.failure(error, socket);
        next(failure);
      }));
    });
    this.server.on('connection', socket => {
      const context = socket.data as LiveContext;
      void socket.join(this.room(context.tenantId, context.sessionId));
      socket.on('session.sync', (input: unknown, acknowledge: unknown) => {
        if (typeof acknowledge !== 'function') return;
        this.track(withLogContext({ ...createLogContext(), tenantId: context.tenantId, connectionId: socket.id, actorHash: context.log.actorHash }, async () => {
          try {
            await this.presence.requireRateLimit(context.tenantId, socket.id);
            const { knownRevision } = parseInput(syncInput, input);
            await this.reauthorize(socket);
            const snapshot = await this.meetings.snapshot(context.authentication.principal, context.sessionId);
            const presence = await this.presence.update(context.tenantId, context.sessionId, 'touch', this.member(socket));
            (acknowledge as Acknowledge)({ ok: true, data: { snapshot, presence, resync: knownRevision !== snapshot.revision } });
          } catch (error) {
            (acknowledge as Acknowledge)({ ok: false, error: this.failure(error, socket) });
            if (!(error instanceof ApiError) || [401, 403, 404, 429].includes(error.status)) this.disconnect(socket, 'ACCESS_ENDED');
          }
        }));
      });
      socket.on('disconnect', () => {
        this.track(withLogContext(context.log, async () => {
          await this.presence.update(context.tenantId, context.sessionId, 'remove', this.member(socket));
          this.logger.info('realtime.disconnected');
        }));
      });
      socket.emit('session.snapshot', context.initial);
      context.initial = undefined;
      withLogContext(context.log, () => this.logger.info('realtime.connected'));
    });
    this.schedule();
  }

  private async authenticate(socket: Socket): Promise<void> {
    const input = parseInput(handshake, socket.handshake.auth);
    const token = this.sessions.tokenFromCookies(input.tenantId, socket.handshake.headers.cookie);
    this.sessions.assertCsrf(input.tenantId, token, input.csrfToken, socket.handshake.headers.origin);
    const authentication = await this.sessions.authenticate(input.tenantId, token);
    const log = { ...createLogContext(), tenantId: input.tenantId, connectionId: socket.id, actorHash: createHmac('sha256', this.config.sessionSecret).update(`actor:${input.tenantId}:${authentication.principal.userId}`).digest('hex').slice(0, 24) };
    await withLogContext(log, async () => {
      if (!this.bus.ready || this.stopped) throw new ApiError('DEPENDENCY_UNAVAILABLE', 503, 'Live updates are temporarily unavailable. Try connecting again.');
      const snapshot = await this.meetings.snapshot(authentication.principal, input.sessionId);
      const presence = await this.presence.update(input.tenantId, input.sessionId, 'touch', `${authentication.principal.userId}:${socket.id}`);
      socket.data = { tenantId: input.tenantId, sessionId: input.sessionId, token: token!, authentication, log, initial: { snapshot, presence, connectionId: socket.id } } satisfies LiveContext;
    });
  }

  private async reauthorize(socket: Socket): Promise<void> {
    const context = socket.data as LiveContext;
    const authentication = await this.sessions.authenticate(context.tenantId, context.token);
    if (authentication.authorizationVersion !== context.authentication.authorizationVersion) throw new ApiError('AUTH_CHANGED', 401, 'Your permissions changed. Reconnect to continue.');
    await this.meetings.access(authentication.principal, context.sessionId);
    context.authentication = authentication;
  }

  private fanout(event: RealtimeEvent): void {
    if (event.type.startsWith('auth.')) {
      for (const socket of this.server!.sockets.sockets.values()) {
        const context = socket.data as LiveContext;
        if (context.tenantId !== event.tenantId) continue;
        if ((event.type === 'auth.session_revoked' && context.authentication.sessionId === event.aggregateId) || (event.type === 'auth.membership_changed' && context.authentication.principal.userId === event.aggregateId)) this.disconnect(socket, 'AUTH_CHANGED');
      }
      return;
    }
    this.server!.to(this.room(event.tenantId, event.aggregateId)).emit('session.changed', event);
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.checking = (async () => {
        const sockets = [...this.server!.sockets.sockets.values()];
        for (let offset = 0; offset < sockets.length; offset += 20) {
          await Promise.all(sockets.slice(offset, offset + 20).map(socket => withLogContext((socket.data as LiveContext).log, async () => {
            try {
              await this.reauthorize(socket);
              const context = socket.data as LiveContext;
              const presence = await this.presence.update(context.tenantId, context.sessionId, 'touch', this.member(socket));
              socket.emit('presence.updated', presence);
            } catch (error) {
              this.failure(error, socket);
              this.disconnect(socket, 'ACCESS_ENDED');
            }
          })));
        }
      })().catch(error => { this.logger.failure(error, { operation: 'realtime.revalidate' }); }).finally(() => { if (!this.stopped) this.schedule(); });
    }, 5000);
    this.timer.unref();
  }

  private disconnect(socket: Socket, code: string): void { socket.emit('session.ended', { code }); socket.disconnect(true); }
  private room(tenantId: string, sessionId: string): string { return `${tenantId}:${sessionId}`; }
  private member(socket: Socket): string { return `${(socket.data as LiveContext).authentication.principal.userId}:${socket.id}`; }

  private failure(error: unknown, socket: Socket) {
    const status = error instanceof ApiError ? error.status : 500;
    const context = socket.data as Partial<LiveContext>;
    const reference = status >= 500 ? this.logger.failure(error, { tenantId: context.tenantId, connectionId: socket.id }) : { errorId: randomUUID() };
    if (status < 500) this.logger.warn('realtime.rejected', { tenantId: context.tenantId, connectionId: socket.id, code: error instanceof ApiError ? error.code : 'INVALID_REQUEST', errorId: reference.errorId });
    return { code: error instanceof ApiError ? error.code : 'INTERNAL_ERROR', message: error instanceof ApiError ? error.message : 'Live updates are temporarily unavailable.', errorId: reference.errorId, traceId: (currentLogContext() ?? context.log ?? createLogContext()).traceId };
  }

  private track(operation: Promise<unknown>): void {
    const task = operation.then(() => {}, error => { if (!this.stopped) this.logger.failure(error, { operation: 'realtime.background' }); }).finally(() => { this.pending.delete(task); });
    this.pending.add(task);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.checking;
    // Redis connection attempts can remain pending while the dependency is down.
    this.bus.onModuleDestroy();
    await this.server?.close();
    await Promise.allSettled(this.pending);
  }
}

@Module({ imports: [AuthorizationModule, MeetingModule, RedisModule], providers: [RealtimeBus, PresenceService, RealtimeGateway], exports: [PresenceService, RealtimeBus] })
export class RealtimeModule {}
