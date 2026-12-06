import { Room, RoomEvent, Track, type RemoteTrack, type RemoteTrackPublication } from 'livekit-client';

export class RemoteScreen {
  private videoTrack?: RemoteTrack;
  private audioTrack?: RemoteTrack;

  constructor(private readonly room: Room, private readonly video: HTMLVideoElement, private readonly state: (value: 'waiting' | 'playing' | 'playback-blocked') => void, private readonly audio?: HTMLAudioElement) {
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    room.on(RoomEvent.TrackSubscribed, this.subscribed);
    room.on(RoomEvent.TrackUnsubscribed, this.unsubscribed);
    room.on(RoomEvent.Disconnected, this.disconnected);
    for (const participant of room.remoteParticipants.values()) for (const publication of participant.trackPublications.values()) if (publication.track) this.subscribed(publication.track, publication);
  }

  async resume(): Promise<void> {
    try {
      await Promise.all([this.video.play(), ...(this.audioTrack && this.audio ? [this.audio.play()] : [])]);
      this.state('playing');
    } catch { this.state('playback-blocked'); }
  }

  dispose(): void {
    this.room.off(RoomEvent.TrackSubscribed, this.subscribed);
    this.room.off(RoomEvent.TrackUnsubscribed, this.unsubscribed);
    this.room.off(RoomEvent.Disconnected, this.disconnected);
    this.disconnected();
  }

  private subscribed = (track: RemoteTrack, publication: RemoteTrackPublication) => {
    if (publication.source === Track.Source.ScreenShare && track.kind === Track.Kind.Video) {
      this.videoTrack?.detach(this.video);
      this.videoTrack = track;
      track.attach(this.video);
      void this.resume();
    }
    if (publication.source === Track.Source.ScreenShareAudio && this.audio) {
      this.audioTrack?.detach(this.audio);
      this.audioTrack = track;
      track.attach(this.audio);
      void this.resume();
    }
  };
  private unsubscribed = (track: RemoteTrack) => {
    if (track === this.videoTrack) { track.detach(this.video); this.videoTrack = undefined; this.video.srcObject = null; this.state('waiting'); }
    if (track === this.audioTrack && this.audio) { track.detach(this.audio); this.audioTrack = undefined; this.audio.srcObject = null; }
  };
  private disconnected = () => {
    if (this.videoTrack) this.unsubscribed(this.videoTrack);
    if (this.audioTrack) this.unsubscribed(this.audioTrack);
  };
}
