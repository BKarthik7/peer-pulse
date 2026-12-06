import { Room } from 'livekit-client';
import { ScreenShare } from '../../apps/web/src/screen-share';
import { ScreenPermissionApi } from '../../apps/web/src/screen-permission-api';
import { RemoteScreen } from '../../apps/web/src/remote-screen';

async function join() {
  const parameters = new URLSearchParams(location.search);
  const base = `/api/tenants/${parameters.get('tenantId')}`;
  const sessionId = parameters.get('sessionId');
  const authentication = await fetch(`${base}/auth/session`);
  if (!authentication.ok) throw new Error('Sign in to this institution first.');
  const { csrfToken } = await authentication.json();
  const connectionId = crypto.randomUUID();
  const endpoint = `${base}/sessions/${sessionId}/media`;
  const response = await fetch(`${endpoint}/access`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken }, body: JSON.stringify({ connectionId }) });
  if (!response.ok) throw new Error((await response.json()).error.message);
  const access = await response.json();
  const room = new Room({ adaptiveStream: false, dynacast: false });
  const screen = new ScreenShare(room, new ScreenPermissionApi(`${endpoint}/${connectionId}/screen`, () => csrfToken), value => {
    document.body.dataset.state = value.state;
    document.querySelector('#status')!.textContent = (value.message ?? value.state) + (value.errorId ? ` Reference: ${value.errorId}` : '');
  });
  const remote = new RemoteScreen(room, document.querySelector<HTMLVideoElement>('#screen')!, state => { document.body.dataset.playback = state; });
  document.querySelector<HTMLButtonElement>('#share')!.onclick = () => { void screen.start({ preferCurrentTab: true }); };
  document.querySelector<HTMLButtonElement>('#stop')!.onclick = () => { void screen.stop(); };
  document.querySelector<HTMLButtonElement>('#play')!.onclick = () => { void remote.resume(); };
  Object.assign(window, { fixture: { room, screen, remote, connectionId } });
  await room.connect(access.serverUrl, access.token);
  document.body.dataset.ready = 'true';
  document.body.dataset.state = 'idle';
}
void join().catch(error => { document.body.dataset.ready = 'error'; document.querySelector('#status')!.textContent = error.message; });
