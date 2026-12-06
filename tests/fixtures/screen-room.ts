import { ScreenShare } from '../../apps/web/src/screen-share';
import { ScreenPermissionApi } from '../../apps/web/src/screen-permission-api';
import { RemoteScreen } from '../../apps/web/src/remote-screen';
import { MediaRoomSession } from '../../apps/web/src/media-room-session';

async function join() {
  const parameters = new URLSearchParams(location.search);
  const tenantId = parameters.get('tenantId')!;
  const base = `/api/tenants/${tenantId}`;
  const sessionId = parameters.get('sessionId')!;
  let ready!: () => void;
  let failed!: (error: Error) => void;
  const connected = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject; });
  const client = new MediaRoomSession({ tenantId, sessionId, retryDelays: [100, 200, 500, 1000, 2000], roomOptions: { adaptiveStream: false, dynacast: false } }, value => {
    document.body.dataset.media = value.state;
    if (value.state === 'connected') ready();
    if (value.state === 'access-ended' || value.state === 'failed') {
      const message = (value.message ?? value.state) + (value.errorId ? ` Reference: ${value.errorId}` : '');
      document.querySelector('#status')!.textContent = message;
      failed(new Error(message));
    }
  });
  Object.assign(window, { mediaClient: client });
  await client.join();
  await connected;
  const connectionId = client.connectionId;
  const endpoint = `${base}/sessions/${sessionId}/media`;
  const room = client.room;
  const screen = new ScreenShare(room, new ScreenPermissionApi(`${endpoint}/${connectionId}/screen`, () => client.csrfToken), value => {
    document.body.dataset.state = value.state;
    document.querySelector('#status')!.textContent = (value.message ?? value.state) + (value.errorId ? ` Reference: ${value.errorId}` : '');
  });
  const remote = new RemoteScreen(room, document.querySelector<HTMLVideoElement>('#screen')!, state => { document.body.dataset.playback = state; });
  document.querySelector<HTMLButtonElement>('#share')!.onclick = () => { void screen.start({ preferCurrentTab: true }); };
  document.querySelector<HTMLButtonElement>('#stop')!.onclick = () => { void screen.stop(); };
  document.querySelector<HTMLButtonElement>('#play')!.onclick = () => { void remote.resume(); };
  document.querySelector<HTMLButtonElement>('#reconnect')!.onclick = () => { void client.join(); };
  Object.assign(window, { fixture: { room, screen, remote, connectionId, client } });
  document.body.dataset.ready = 'true';
  document.body.dataset.state = 'idle';
}
void join().catch(error => { document.body.dataset.ready = 'error'; document.querySelector('#status')!.textContent = error.message; });
