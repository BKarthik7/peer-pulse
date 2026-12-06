import {
  ConnectionState,
  ParticipantEvent,
  Room,
  RoomEvent,
  Track,
  type LocalTrackPublication,
} from 'livekit-client';
import { TenantApi, describeError } from './tenant-api';

export interface StageDeviceStatus {
  state: 'idle' | 'requesting' | 'publishing' | 'error';
  message?: string;
}

/** Owns existing device tracks; reconnect and refresh never request device capture. */
export class StageDevices {
  private stream?: MediaStream;
  private readonly tracks = new Set<MediaStreamTrack>();
  private generation = 0;
  private starting = false;
  private disposed = false;
  private leaseId?: string;
  private renewal?: ReturnType<typeof setTimeout>;
  private stopping?: Promise<void>;

  constructor(
    private readonly room: Room,
    private readonly api: TenantApi,
    private readonly endpoint: string,
    private readonly changed: (status: StageDeviceStatus) => void,
  ) {
    room.on(RoomEvent.Disconnected, this.disconnected);
    room.on(RoomEvent.LocalTrackUnpublished, this.unpublished);
  }

  async start(camera: boolean, microphone: boolean): Promise<void> {
    if (this.disposed || this.starting || this.stream || this.stopping) return;
    if (!camera && !microphone) {
      this.changed({
        state: 'error',
        message: 'Choose a camera or microphone before joining the stage.',
      });
      return;
    }
    if (this.room.state !== ConnectionState.Connected) {
      this.changed({ state: 'error', message: 'Connect to session media first.' });
      return;
    }
    this.starting = true;
    const generation = ++this.generation;
    this.changed({ state: 'requesting' });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: camera
          ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 24 } }
          : false,
        audio: microphone,
      });
      if (generation !== this.generation) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      for (const track of stream.getTracks())
        track.addEventListener('ended', this.captureEnded, { once: true });
      const grant = await this.api.post<{ leaseId: string }>(`${this.endpoint}/stage`, {
        enabled: true,
      });
      if (generation !== this.generation) {
        await this.api.post(`${this.endpoint}/stage`, { enabled: false });
        return;
      }
      this.leaseId = grant.leaseId;
      await this.waitForPermission(camera, microphone);
      for (const track of stream.getTracks()) {
        if (generation !== this.generation) return;
        this.tracks.add(track);
        await this.room.localParticipant.publishTrack(track, {
          source: track.kind === 'video' ? Track.Source.Camera : Track.Source.Microphone,
          name: track.kind === 'video' ? 'Camera' : 'Microphone',
        });
        if (generation !== this.generation) await this.room.localParticipant.unpublishTrack(track);
      }
      if (generation !== this.generation) return;
      this.changed({ state: 'publishing' });
      this.renew(generation);
    } catch (error) {
      await this.stop();
      if (!this.disposed)
        this.changed({
          state: 'error',
          message:
            error instanceof DOMException && error.name === 'NotAllowedError'
              ? 'Camera or microphone access was cancelled or blocked.'
              : describeError(error),
        });
    } finally {
      this.starting = false;
    }
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    ++this.generation;
    clearTimeout(this.renewal);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    const tracks = [...this.tracks];
    this.tracks.clear();
    const release = !!this.leaseId;
    this.leaseId = undefined;
    this.stopping = (async () => {
      await Promise.allSettled(
        tracks.map((track) => this.room.localParticipant.unpublishTrack(track)),
      );
      if (release)
        try {
          await this.api.post(`${this.endpoint}/stage`, { enabled: false });
        } catch {}
      if (!this.disposed) this.changed({ state: 'idle' });
    })().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.room.off(RoomEvent.Disconnected, this.disconnected);
    this.room.off(RoomEvent.LocalTrackUnpublished, this.unpublished);
    return this.stop();
  }

  private waitForPermission(camera: boolean, microphone: boolean): Promise<void> {
    const participant = this.room.localParticipant;
    const sources = [
      ...(camera ? [Track.Source.Camera] : []),
      ...(microphone ? [Track.Source.Microphone] : []),
    ];
    const permitted = () =>
      participant.permissions?.canPublish &&
      sources.every(
        (source) =>
          !participant.permissions!.canPublishSources.length ||
          participant.permissions!.canPublishSources.includes(Track.sourceToProto(source)),
      );
    if (permitted()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        participant.off(ParticipantEvent.ParticipantPermissionsChanged, changed);
        reject(new Error('Publishing confirmation timed out'));
      }, 3000);
      const changed = () => {
        if (permitted()) {
          clearTimeout(timeout);
          participant.off(ParticipantEvent.ParticipantPermissionsChanged, changed);
          resolve();
        }
      };
      participant.on(ParticipantEvent.ParticipantPermissionsChanged, changed);
      changed();
    });
  }

  private renew(generation: number): void {
    this.renewal = setTimeout(() => {
      if (generation !== this.generation || !this.leaseId) return;
      void this.api.post(`${this.endpoint}/heartbeat`, { leaseId: this.leaseId }).then(
        () => {
          if (generation === this.generation) this.renew(generation);
        },
        async () => {
          if (generation !== this.generation) return;
          await this.stop();
          if (!this.disposed)
            this.changed({
              state: 'error',
              message: 'Your publishing permission ended. Camera and microphone capture stopped.',
            });
        },
      );
    }, 5000);
  }

  private captureEnded = () => {
    void this.stop();
  };
  private disconnected = () => {
    void this.stop();
  };
  private unpublished = (publication: LocalTrackPublication) => {
    if (
      this.room.state === ConnectionState.Connected &&
      publication.track &&
      this.tracks.has(publication.track.mediaStreamTrack)
    )
      void this.stop();
  };
}
