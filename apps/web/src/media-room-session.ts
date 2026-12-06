import { DefaultReconnectPolicy, DisconnectReason, Room, RoomEvent, type RoomOptions } from 'livekit-client';
import type { LoginSessionView, MediaAccessGrant } from '@peer-pulse/contracts';
import { MediaConnectionIdentity } from './media-connection-identity';
import { ReconnectBudget } from './reconnect-budget';
import { ApiRequestError } from './api-request-error';

export interface MediaRoomStatus { state: 'connecting' | 'connected' | 'reconnecting' | 'access-ended' | 'failed'; connectionId: string; message?: string; errorId?: string }
interface MediaRoomOptions { tenantId: string; sessionId: string; apiBase?: string; retryDelays?: readonly number[]; roomOptions?: Partial<RoomOptions> }

/** Owns media transport recovery. It never requests a camera, microphone, or screen. */
export class MediaRoomSession {
  readonly room: Room;
  private readonly identity: MediaConnectionIdentity;
  private readonly budget: ReconnectBudget;
  private readonly controller = new AbortController();
  private retry?: ReturnType<typeof setTimeout>;
  private joining?: Promise<void>;
  private closed = false;
  private terminal = false;
  private csrf = '';
  private failureId?: string;

  constructor(private readonly options: MediaRoomOptions, private readonly changed: (value: MediaRoomStatus) => void) {
    this.identity = new MediaConnectionIdentity(options.tenantId, options.sessionId);
    this.budget = new ReconnectBudget(options.retryDelays);
    this.room = new Room({ adaptiveStream: true, dynacast: true, reconnectPolicy: new DefaultReconnectPolicy([...(options.retryDelays ?? [0, 500, 1000, 2000, 5000])]), ...options.roomOptions });
    this.room.on(RoomEvent.Connected, this.connected);
    this.room.on(RoomEvent.Reconnected, this.connected);
    this.room.on(RoomEvent.Reconnecting, this.reconnecting);
    this.room.on(RoomEvent.SignalReconnecting, this.reconnecting);
    this.room.on(RoomEvent.Disconnected, this.disconnected);
  }

  get connectionId(): string { return this.identity.current; }
  get csrfToken(): string { return this.csrf; }

  join(): Promise<void> {
    if (this.closed) return Promise.resolve();
    clearTimeout(this.retry);
    this.retry = undefined;
    this.terminal = false;
    this.budget.reset();
    return this.attempt();
  }

  async dispose(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retry);
    this.controller.abort();
    this.room.off(RoomEvent.Connected, this.connected);
    this.room.off(RoomEvent.Reconnected, this.connected);
    this.room.off(RoomEvent.Reconnecting, this.reconnecting);
    this.room.off(RoomEvent.SignalReconnecting, this.reconnecting);
    this.room.off(RoomEvent.Disconnected, this.disconnected);
    await this.room.disconnect();
    await this.joining;
  }

  private attempt(): Promise<void> {
    this.joining ??= this.performJoin().finally(() => { this.joining = undefined; });
    return this.joining;
  }

  private async performJoin(): Promise<void> {
    this.report('connecting');
    try {
      const base = this.options.apiBase ?? `/api/tenants/${this.options.tenantId}`;
      const authentication = await this.request<LoginSessionView>(`${base}/auth/session`);
      this.csrf = authentication.csrfToken;
      let access: MediaAccessGrant;
      try { access = await this.access(base); }
      catch (error) {
        if (!(error instanceof ApiRequestError) || !['CREATE_CONFLICT', 'MEDIA_ACCESS_DENIED'].includes(error.code)) throw error;
        this.identity.rotate();
        access = await this.access(base);
      }
      if (this.closed) return;
      await this.room.connect(access.serverUrl, access.token, { autoSubscribe: true, maxRetries: 0, websocketTimeout: 5000, peerConnectionTimeout: 5000 });
      if (this.closed) await this.room.disconnect();
    } catch (error) {
      if (this.closed) return;
      this.failureId = error instanceof ApiRequestError ? error.errorId : undefined;
      if (error instanceof ApiRequestError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        this.terminal = true;
        this.report('access-ended', error.message, error.errorId);
      } else this.scheduleRetry();
    }
  }

  private access(base: string) {
    return this.request<MediaAccessGrant>(`${base}/sessions/${this.options.sessionId}/media/access`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': this.csrf }, body: JSON.stringify({ connectionId: this.connectionId }) });
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(url, { ...init, credentials: 'same-origin', signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(5000)]) });
    if (!response.ok) throw await ApiRequestError.from(response);
    return response.json() as Promise<T>;
  }

  private connected = () => { if (!this.closed) { this.failureId = undefined; this.budget.reset(); clearTimeout(this.retry); this.retry = undefined; this.report('connected'); } };
  private reconnecting = () => { if (!this.closed) this.report('reconnecting', 'Reconnecting to the meeting.'); };
  private disconnected = (reason?: DisconnectReason) => {
    if (this.closed) return;
    if ([DisconnectReason.PARTICIPANT_REMOVED, DisconnectReason.DUPLICATE_IDENTITY, DisconnectReason.ROOM_DELETED].includes(reason ?? DisconnectReason.UNKNOWN_REASON)) {
      this.terminal = true;
      if (reason === DisconnectReason.DUPLICATE_IDENTITY) this.identity.rotate();
      this.report('access-ended', 'This media connection ended. Reconnect manually after checking your access.');
    } else this.scheduleRetry();
  };

  private scheduleRetry(): void {
    if (this.closed || this.terminal || this.retry) return;
    const delay = this.budget.next();
    if (delay === undefined) { this.terminal = true; this.report('failed', 'The meeting is unavailable. Reconnect to try again.', this.failureId); return; }
    this.report('reconnecting', 'Reconnecting to the meeting.');
    this.retry = setTimeout(() => { this.retry = undefined; if (!this.closed && !this.terminal) void this.attempt(); }, delay);
  }

  private report(state: MediaRoomStatus['state'], message?: string, errorId?: string) { if (!this.closed) this.changed({ state, connectionId: this.connectionId, message, errorId }); }
}
