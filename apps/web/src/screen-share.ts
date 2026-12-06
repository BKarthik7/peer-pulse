import { ConnectionState, ParticipantEvent, Room, RoomEvent, Track, type LocalTrackPublication } from 'livekit-client';

export interface ScreenPermission { set(enabled: boolean): Promise<void>; renew?(): Promise<void>; resume?(): Promise<void> }
export type ScreenShareState = 'idle' | 'requesting' | 'sharing' | 'reconnecting' | 'stopping' | 'error';
export interface ScreenShareStatus { state: ScreenShareState; message?: string; errorId?: string }

/** One capture lifecycle per connected room. Capture always starts inside the user's gesture. */
export class ScreenShare {
  private stream?: MediaStream;
  private readonly tracks = new Set<MediaStreamTrack>();
  private generation = 0;
  private permissionRequested = false;
  private stopping?: Promise<void>;
  private state: ScreenShareState = 'idle';
  private renewal?: ReturnType<typeof setTimeout>;

  constructor(private readonly room: Room, private readonly permission: ScreenPermission, private readonly status: (value: ScreenShareStatus) => void) {
    room.on(RoomEvent.Disconnected, this.disconnected);
    room.on(RoomEvent.LocalTrackUnpublished, this.unpublished);
    room.on(RoomEvent.Reconnecting, this.reconnecting);
    room.on(RoomEvent.SignalReconnecting, this.reconnecting);
    room.on(RoomEvent.Reconnected, this.reconnected);
  }

  async start(options: { audio?: boolean; preferCurrentTab?: boolean } = {}): Promise<void> {
    if (this.state === 'requesting' || this.state === 'sharing' || this.state === 'reconnecting' || this.stopping) return;
    if (this.room.state !== ConnectionState.Connected) { this.report('Join the session before sharing a screen.'); return; }
    if (!navigator.mediaDevices?.getDisplayMedia) { this.report('Screen sharing needs a supported browser on HTTPS or localhost.'); return; }
    const generation = ++this.generation;
    this.change('requesting');
    try {
      // Do not await HTTP or any other operation before this browser consent call.
      const captureOptions: DisplayMediaStreamOptions & { preferCurrentTab?: boolean } = { video: true, audio: options.audio ?? false, preferCurrentTab: options.preferCurrentTab ?? false };
      const stream = await navigator.mediaDevices.getDisplayMedia(captureOptions);
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      const video = stream.getVideoTracks()[0];
      if (!video || video.readyState !== 'live') throw new Error('The selected screen is no longer available.');
      video.addEventListener('ended', this.captureEnded, { once: true });
      this.permissionRequested = true;
      await this.permission.set(true);
      if (generation !== this.generation) { await this.permission.set(false); return; }
      await this.waitForPermission();
      for (const track of stream.getTracks()) {
        if (generation !== this.generation) break;
        this.tracks.add(track);
        await this.room.localParticipant.publishTrack(track, { source: track.kind === 'video' ? Track.Source.ScreenShare : Track.Source.ScreenShareAudio, name: track.kind === 'video' ? 'Shared screen' : 'Shared tab audio' });
        if (generation !== this.generation) await this.room.localParticipant.unpublishTrack(track);
      }
      if (generation !== this.generation) { await this.permission.set(false); return; }
      this.change('sharing');
      this.scheduleRenewal(generation);
    } catch (error) {
      const message = this.message(error);
      await this.stop();
      this.report(message, error instanceof Error && 'errorId' in error && typeof error.errorId === 'string' ? error.errorId : undefined);
    }
  }

  stop(): Promise<void> {
    this.stopping ??= this.performStop().finally(() => { this.stopping = undefined; });
    return this.stopping;
  }

  async dispose(): Promise<void> {
    this.room.off(RoomEvent.Disconnected, this.disconnected);
    this.room.off(RoomEvent.LocalTrackUnpublished, this.unpublished);
    this.room.off(RoomEvent.Reconnecting, this.reconnecting);
    this.room.off(RoomEvent.SignalReconnecting, this.reconnecting);
    this.room.off(RoomEvent.Reconnected, this.reconnected);
    await this.stop();
  }

  private async performStop(): Promise<void> {
    ++this.generation;
    clearTimeout(this.renewal);
    this.change('stopping');
    // Stop capture immediately, independently of network or unpublish failures.
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    const tracks = [...this.tracks];
    this.tracks.clear();
    const results = await Promise.allSettled(tracks.map(track => this.room.localParticipant.unpublishTrack(track)));
    const unpublishFailed = results.some(result => result.status === 'rejected');
    let releaseFailed = false;
    if (this.permissionRequested) {
      this.permissionRequested = false;
      try { await this.permission.set(false); } catch { releaseFailed = true; }
    }
    this.change('idle', releaseFailed || unpublishFailed ? 'Capture stopped. The server will finish cleaning up the connection.' : undefined);
  }

  private waitForPermission(): Promise<void> {
    const participant = this.room.localParticipant;
    const permitted = () => participant.permissions?.canPublish && (!participant.permissions.canPublishSources.length || participant.permissions.canPublishSources.includes(Track.sourceToProto(Track.Source.ScreenShare)));
    if (permitted()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { participant.off(ParticipantEvent.ParticipantPermissionsChanged, changed); reject(new Error('The server did not confirm screen publishing permission. Try again.')); }, 3000);
      const changed = () => {
        if (!permitted()) return;
        clearTimeout(timeout);
        participant.off(ParticipantEvent.ParticipantPermissionsChanged, changed);
        resolve();
      };
      participant.on(ParticipantEvent.ParticipantPermissionsChanged, changed);
      changed();
    });
  }

  private scheduleRenewal(generation: number): void {
    if (!this.permission.renew) return;
    this.renewal = setTimeout(() => {
      this.renewal = undefined;
      if (generation !== this.generation || !['sharing', 'reconnecting'].includes(this.state)) return;
      void this.permission.renew!().then(() => {
        if (generation === this.generation && ['sharing', 'reconnecting'].includes(this.state)) this.scheduleRenewal(generation);
      }, async () => {
        if (generation !== this.generation) return;
        await this.stop();
        this.report('Your publishing permission ended. Screen capture has stopped.');
      });
    }, 5000);
  }

  private captureEnded = () => { void this.stop(); };
  private disconnected = () => {
    if (['sharing', 'requesting', 'reconnecting'].includes(this.state)) void this.stop().then(() => this.report('The connection ended. Screen capture has stopped.'));
  };
  private unpublished = (publication: LocalTrackPublication) => {
    if (publication.source === Track.Source.ScreenShare && this.state === 'sharing' && this.room.state === ConnectionState.Connected) void this.stop().then(() => this.report('Screen sharing ended because publishing permission changed.'));
  };
  private reconnecting = () => {
    if (this.state === 'sharing') this.change('reconnecting', 'Reconnecting. Your browser is still capturing this screen.');
  };
  private reconnected = () => {
    if (this.state !== 'reconnecting') return;
    const generation = this.generation;
    void (async () => {
      try {
        if (this.stream?.getVideoTracks()[0]?.readyState !== 'live') throw new Error('Share again to select a screen.');
        await this.permission.resume?.();
        await this.waitForPermission();
        if (generation === this.generation) this.change('sharing');
      } catch {
        if (generation !== this.generation) return;
        await this.stop();
        this.report('Screen sharing could not resume. Click Share again to select a screen.');
      }
    })();
  };
  private change(state: ScreenShareState, message?: string) { this.state = state; this.status({ state, message }); }
  private report(message: string, errorId?: string) { this.state = 'error'; this.status({ state: 'error', message, errorId }); }
  private message(error: unknown): string {
    if (error instanceof DOMException) {
      if (error.name === 'NotAllowedError') return 'Screen sharing was cancelled or blocked. You can try again.';
      if (error.name === 'NotFoundError') return 'No screen or window is available to share.';
      if (error.name === 'AbortError') return 'Screen sharing did not start. Try again.';
    }
    return error instanceof Error ? error.message : 'Screen sharing could not start. Try again.';
  }
}
