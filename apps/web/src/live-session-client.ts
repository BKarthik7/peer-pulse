import { io, type ManagerOptions, type SocketOptions, type Socket } from 'socket.io-client';
import type { ApiErrorResponse, LiveSessionEvent, LiveSessionSnapshot, LiveSyncReply, MeetingSnapshotView, PresenceView } from '@peer-pulse/contracts';

interface LiveSessionOptions { url: string; tenantId: string; sessionId: string; csrfToken: string }
interface LiveSessionObserver {
  snapshot(value: MeetingSnapshotView): void;
  presence?(value: PresenceView): void;
  connection?(state: 'connected' | 'disconnected'): void;
  ended?(code: string): void;
  error?(failure: { code: string; message: string; errorId?: string; traceId?: string }): void;
}
type SocketFactory = (url: string, options: Partial<ManagerOptions & SocketOptions>) => Socket;

/** Owns one disposable view connection. PostgreSQL snapshots remain authoritative. */
export class LiveSessionClient {
  private readonly socket: Socket;
  private revision = -1;
  private requestedRevision = -1;
  private syncing = false;
  private closed = false;

  constructor(private readonly options: LiveSessionOptions, private readonly observer: LiveSessionObserver, factory: SocketFactory = io) {
    this.socket = factory(options.url, { path: '/live/socket.io', transports: ['websocket'], withCredentials: true, autoConnect: false, reconnection: true, reconnectionAttempts: 5, reconnectionDelay: 500, reconnectionDelayMax: 5000, auth: { tenantId: options.tenantId, sessionId: options.sessionId, csrfToken: options.csrfToken } });
    this.socket.on('connect', () => {
      this.revision = -1;
      this.requestedRevision = -1;
      this.observer.connection?.('connected');
    });
    this.socket.on('session.snapshot', (value: LiveSessionSnapshot) => {
      this.apply(value.snapshot);
      this.observer.presence?.(value.presence);
    });
    this.socket.on('session.changed', (event: LiveSessionEvent) => {
      if (event.tenantId !== options.tenantId || event.aggregateId !== options.sessionId || event.revision <= this.revision) return;
      this.requestedRevision = Math.max(this.requestedRevision, event.revision);
      void this.sync();
    });
    this.socket.on('presence.updated', (value: PresenceView) => this.observer.presence?.(value));
    this.socket.on('session.ended', ({ code }: { code: string }) => this.observer.ended?.(code));
    this.socket.on('disconnect', () => this.observer.connection?.('disconnected'));
    this.socket.on('connect_error', (error: Error & { data?: ApiErrorResponse['error'] }) => {
      this.observer.error?.(error.data ?? { code: 'CONNECTION_FAILED', message: 'Unable to connect to live updates.' });
    });
  }

  connect(): void { if (!this.closed) this.socket.connect(); }

  async sync(): Promise<void> {
    if (this.syncing || this.closed || !this.socket.connected) return;
    this.syncing = true;
    try {
      do {
        const result = await this.socket.timeout(5000).emitWithAck('session.sync', { knownRevision: this.revision }) as LiveSyncReply;
        if (this.closed) return;
        if (!result.ok) { this.observer.error?.(result.error); return; }
        this.apply(result.data.snapshot);
        this.observer.presence?.(result.data.presence);
      } while (this.requestedRevision > this.revision && !this.closed && this.socket.connected);
    } catch {
      if (!this.closed) this.observer.error?.({ code: 'SYNC_FAILED', message: 'Unable to refresh the session. Reconnect to try again.' });
    } finally { this.syncing = false; }
  }

  close(): void {
    this.closed = true;
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }

  private apply(snapshot: MeetingSnapshotView): void {
    if (this.closed || snapshot.tenantId !== this.options.tenantId || snapshot.id !== this.options.sessionId || snapshot.revision <= this.revision) return;
    this.revision = snapshot.revision;
    this.observer.snapshot(snapshot);
  }
}
