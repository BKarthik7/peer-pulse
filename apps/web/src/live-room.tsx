import { useEffect, useRef, useState } from 'react';
import {
  RoomEvent,
  Track,
  type Participant,
  type Room,
  type LocalTrackPublication,
} from 'livekit-client';
import type { MediaCapabilitiesView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useData } from './hooks';
import { LoadState, Notice } from './ui';
import { MediaRoomSession, type MediaRoomStatus } from './media-room-session';
import { ScreenShare, type ScreenShareStatus } from './screen-share';
import { ScreenPermissionApi } from './screen-permission-api';
import { RemoteScreen } from './remote-screen';
import { StageDevices, type StageDeviceStatus } from './stage-devices';

interface Controls {
  client: MediaRoomSession;
  screen: ScreenShare;
  devices: StageDevices;
  remote: RemoteScreen;
}

export function LiveRoom({
  sessionId,
  live,
  eligible,
  host,
}: {
  sessionId: string;
  live: boolean;
  eligible: boolean;
  host: boolean;
}) {
  const { api, institution } = useWorkspace();
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const clientRef = useRef<MediaRoomSession | undefined>(undefined);
  const [controls, setControls] = useState<Controls>();
  const [media, setMedia] = useState<MediaRoomStatus>();
  const [share, setShare] = useState<ScreenShareStatus>({ state: 'idle' });
  const [devices, setDevices] = useState<StageDeviceStatus>({ state: 'idle' });
  const [playback, setPlayback] = useState('waiting');
  const [currentTab, setCurrentTab] = useState(false);
  const [camera, setCamera] = useState(true);
  const [microphone, setMicrophone] = useState(true);
  const action = useAction();
  const base = `sessions/${sessionId}/media`;
  const stage = useData(
    (signal) => api.get<MediaCapabilitiesView>(`${base}/state`, signal),
    [api, base],
  );
  useEffect(() => {
    let active = true;
    let binding = '';
    let current: Controls | undefined;
    let localScreen: LocalTrackPublication | undefined;
    const client = new MediaRoomSession({ tenantId: institution.id, sessionId }, (status) => {
      if (!active) return;
      setMedia(status);
      if (status.state === 'connected' && binding !== status.connectionId) {
        binding = status.connectionId;
        void current?.screen.dispose();
        void current?.devices.dispose();
        const connection = status.connectionId;
        const screen = new ScreenShare(
          client.room,
          new ScreenPermissionApi(
            `${api.base}/${base}/${connection}/screen`,
            () => client.csrfToken,
          ),
          (value) => {
            if (active && binding === connection) {
              setShare(value);
              if (['sharing', 'idle', 'error'].includes(value.state)) stage.reload();
            }
          },
        );
        const devices = new StageDevices(client.room, api, `${base}/${connection}`, (value) => {
          if (active && binding === connection) {
            setDevices(value);
            if (['publishing', 'idle', 'error'].includes(value.state)) stage.reload();
          }
        });
        current = { client, screen, devices, remote };
        setControls(current);
      }
    });
    clientRef.current = client;
    const remote = new RemoteScreen(
      client.room,
      video.current!,
      (value) => {
        if (active) setPlayback(value);
      },
      audio.current!,
    );
    const published = (publication: LocalTrackPublication) => {
      if (publication.source === Track.Source.ScreenShare && publication.track) {
        localScreen = publication;
        publication.track.attach(video.current!);
      }
    };
    const unpublished = (publication: LocalTrackPublication) => {
      if (publication === localScreen) {
        publication.track?.detach(video.current!);
        localScreen = undefined;
      }
    };
    client.room.on(RoomEvent.LocalTrackPublished, published);
    client.room.on(RoomEvent.LocalTrackUnpublished, unpublished);
    const timer = setInterval(stage.reload, 5000);
    void client.join();
    return () => {
      active = false;
      clearInterval(timer);
      client.room.off(RoomEvent.LocalTrackPublished, published);
      client.room.off(RoomEvent.LocalTrackUnpublished, unpublished);
      localScreen?.track?.detach(video.current!);
      remote.dispose();
      void current?.screen.dispose();
      void current?.devices.dispose();
      void client.dispose();
      clientRef.current = undefined;
    };
  }, [api, institution.id, sessionId]);
  useEffect(() => {
    if (!eligible || !live) {
      void controls?.screen.stop();
      void controls?.devices.stop();
    }
  }, [controls, eligible, live]);
  const sharing = ['requesting', 'sharing', 'reconnecting'].includes(share.state);
  const connected = media?.state === 'connected';
  return (
    <section className="card live-room">
      <div className="section-heading">
        <h3>Live stage</h3>
        <span role="status" className="pill">
          Media: {media?.state ?? 'connecting'}
        </span>
      </div>
      <div className="screen-canvas">
        <video ref={video} aria-label="Shared presentation screen" autoPlay playsInline muted />
        <audio ref={audio} autoPlay />
        <div className="screen-caption">
          {sharing
            ? 'You are sharing your screen'
            : playback === 'waiting'
              ? 'The shared screen will appear here'
              : 'Shared presentation'}
        </div>
      </div>
      <div className="button-row">
        <button
          className="secondary"
          onClick={() => {
            void action.run(async () => {
              await clientRef.current?.room.startAudio();
              await controls?.remote.resume();
            });
          }}
        >
          Enable playback & audio
        </button>
        {['failed', 'access-ended'].includes(media?.state ?? '') && (
          <button
            onClick={() => {
              void clientRef.current?.join();
            }}
          >
            Reconnect media
          </button>
        )}
      </div>
      <Notice
        error={
          media?.message && ['failed', 'access-ended'].includes(media.state)
            ? `${media.message}${media.errorId ? ` Reference: ${media.errorId}` : ''}`
            : undefined
        }
      />
      <Notice
        error={
          share.message && share.state === 'error'
            ? `${share.message}${share.errorId ? ` Reference: ${share.errorId}` : ''}`
            : undefined
        }
      />
      {eligible && live && (
        <p role="status" className="muted">
          Screen share: {share.state}
          {share.state === 'reconnecting' ? ' · Your browser is still capturing.' : ''}
        </p>
      )}
      {playback === 'playback-blocked' && (
        <Notice>Playback is paused by your browser. Choose Enable playback & audio.</Notice>
      )}
      {eligible && live && (
        <div className="publishing-controls">
          <div>
            <h4>Share a screen</h4>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={currentTab}
                disabled={sharing}
                onChange={(event) => setCurrentTab(event.target.checked)}
              />
              Prefer this browser tab
            </label>
            <div className="button-row">
              <button
                disabled={!connected || !controls || sharing}
                onClick={() => {
                  void controls?.screen.start({ preferCurrentTab: currentTab });
                }}
              >
                Share screen
              </button>
              <button
                className="secondary"
                disabled={!sharing}
                onClick={() => {
                  void controls?.screen.stop();
                }}
              >
                Stop screen sharing
              </button>
            </div>
          </div>
          <div>
            <h4>Camera & microphone</h4>
            <div className="button-row">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={camera}
                  disabled={devices.state !== 'idle' && devices.state !== 'error'}
                  onChange={(event) => setCamera(event.target.checked)}
                />
                Camera
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={microphone}
                  disabled={devices.state !== 'idle' && devices.state !== 'error'}
                  onChange={(event) => setMicrophone(event.target.checked)}
                />
                Microphone
              </label>
            </div>
            <div className="button-row">
              <button
                disabled={
                  !connected || !controls || ['requesting', 'publishing'].includes(devices.state)
                }
                onClick={() => {
                  void controls?.devices.start(camera, microphone);
                }}
              >
                Join stage with devices
              </button>
              <button
                className="secondary"
                disabled={!sharing && !['requesting', 'publishing'].includes(devices.state)}
                onClick={() => {
                  void controls?.screen.stop();
                  void controls?.devices.stop();
                }}
              >
                Leave stage & stop sharing
              </button>
            </div>
            <p role="status" className="muted">
              Devices: {devices.state}
            </p>
            <Notice error={devices.message} />
          </div>
        </div>
      )}
      {controls && <ParticipantTiles room={controls.client.room} />}
      <div className="section-heading">
        <h4>{stage.data?.participants.length ?? '—'} / 12 publishing places</h4>
        <button className="text-button" onClick={stage.reload}>
          Refresh stage
        </button>
      </div>
      <LoadState {...stage} retry={stage.reload} />
      <ul className="people-list">
        {stage.data?.participants.map((person) => (
          <li key={person.connectionId}>
            <span>
              {person.displayName} · Place {person.slot}
              {person.screenEnabled ? ' · Screen' : ''}
            </span>
            {host && (
              <div className="button-row">
                {!person.screenEnabled && (
                  <button
                    className="secondary"
                    disabled={action.busy}
                    onClick={() => {
                      void action.run(async () => {
                        await api.post(`${base}/screen-owner`, {
                          connectionId: person.connectionId,
                        });
                        stage.reload();
                      });
                    }}
                  >
                    Hand screen to {person.displayName}
                  </button>
                )}
                <button
                  className="text-button"
                  disabled={action.busy}
                  onClick={() => {
                    void action.run(async () => {
                      await api.post(`${base}/stage/${person.connectionId}`, { enabled: false });
                      stage.reload();
                    });
                  }}
                >
                  Remove {person.displayName} from stage
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {host && stage.data?.screenOwnerConnectionId && (
        <button
          className="secondary"
          disabled={action.busy}
          onClick={() => {
            void action.run(async () => {
              await api.post(`${base}/screen-owner`, { connectionId: null });
              stage.reload();
            });
          }}
        >
          Withdraw screen permission
        </button>
      )}
      <Notice error={action.error} />
    </section>
  );
}

function ParticipantTiles({ room }: { room: Room }) {
  const [, update] = useState(0);
  useEffect(() => {
    const changed = () => update((value) => value + 1);
    const events = [
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ] as const;
    events.forEach((event) => room.on(event, changed));
    return () => {
      events.forEach((event) => room.off(event, changed));
    };
  }, [room]);
  const participants = [room.localParticipant, ...room.remoteParticipants.values()].filter(
    (person) =>
      [...person.trackPublications.values()].some(
        (publication) =>
          publication.track &&
          [Track.Source.Camera, Track.Source.Microphone].includes(publication.source),
      ),
  );
  return (
    <div className="participant-grid">
      {participants.map((participant) => (
        <ParticipantTile
          key={participant.identity}
          participant={participant}
          local={participant === room.localParticipant}
        />
      ))}
    </div>
  );
}

function ParticipantTile({ participant, local }: { participant: Participant; local: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const camera = [...participant.trackPublications.values()].find(
    (publication) => publication.source === Track.Source.Camera,
  )?.track;
  const microphone = [...participant.trackPublications.values()].find(
    (publication) => publication.source === Track.Source.Microphone,
  )?.track;
  useEffect(() => {
    const videoElement = video.current!;
    const audioElement = audio.current!;
    camera?.attach(videoElement);
    if (!local) microphone?.attach(audioElement);
    return () => {
      camera?.detach(videoElement);
      if (!local) microphone?.detach(audioElement);
    };
  }, [camera, microphone, local]);
  return (
    <div className="participant-tile">
      <video
        ref={video}
        aria-label={`${participant.name || 'Participant'} camera`}
        autoPlay
        playsInline
        muted
      />
      <audio ref={audio} autoPlay />
      <span>
        {participant.name || 'Participant'}
        {local ? ' (you)' : ''}
      </span>
    </div>
  );
}
