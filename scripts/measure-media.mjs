import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import { chromium } from '@playwright/test';
import { AccessToken, ParticipantInfo_State, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { freePort, startLiveKit } from '../tests/livekit-server.ts';
import { capacityHost, processSampler } from './capacity-metrics.mjs';

const { values } = parseArgs({ options: { attendees: { type: 'string', default: '500' }, publishers: { type: 'string', default: '12' }, seconds: { type: 'string', default: '60' }, ramp: { type: 'string', default: '10' }, 'sfu-memory': { type: 'string', default: '8GiB' } } });
const attendees = Number(values.attendees), publishers = Number(values.publishers), seconds = Number(values.seconds), ramp = Number(values.ramp);
assert([attendees, publishers, seconds, ramp].every(Number.isSafeInteger), 'Benchmark parameters must be integers');
assert(publishers >= 1 && publishers <= 12 && attendees > publishers && attendees <= 500, 'Use 1–12 publishers and at most 500 total attendees');
assert(seconds >= 10 && seconds <= 300 && ramp >= 1 && ramp <= 10, 'Use 10–300 steady seconds and 1–10 joins per second');
assert(['2GiB', '4GiB', '8GiB'].includes(values['sfu-memory']), 'Use an explicit 2GiB, 4GiB or 8GiB SFU Go memory target');
const cli = resolve('.local/bin/lk');
assert.equal(execFileSync(cli, ['--version'], { encoding: 'utf8' }).trim(), 'lk version 2.20.2', 'Install the checksum-verified LiveKit CLI 2.20.2');
const directory = resolve('.local/capacity', `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
await mkdir(directory, { recursive: true, mode: 0o700 });
await writeFile(resolve(directory, 'empty.toml'), '', { mode: 0o600 });
const report = { version: 1, startedAt: new Date().toISOString(), host: capacityHost(), scenario: { attendees, publishers, subscribers: attendees - publishers, cameraTracks: publishers, microphoneTracks: publishers, screenTracks: 1, steadySeconds: seconds, rampPerSecond: ramp, cameraLayout: '4x4', videoCodec: 'h264', scope: 'isolated loopback SFU transport; synthetic media; administrative grants; application authorization is tested separately' }, tools: { livekit: '1.13.11', cli: '2.20.2' }, samples: [], passed: false };
const sampleProcess = processSampler();
report.resourceTargets = { sfuGoMemory: values['sfu-memory'], generatorGoMemory: '4GiB', goProcessors: report.host.availableCpus };
report.sfuGc = { collections: 0, cumulativeCpuPercent: null, peakLiveHeapMiB: 0, lastHeapGoalMiB: null };
let gcTail = '';
let sfuDiagnostics = '';
const observeGc = chunk => {
  sfuDiagnostics = (sfuDiagnostics + chunk).slice(-64000);
  gcTail = (gcTail + chunk).slice(-8000);
  const lines = gcTail.split('\n'); gcTail = lines.pop();
  for (const line of lines) {
    const match = line.match(/^gc (\d+) @[\d.]+s (\d+)%: .*?, \d+->\d+->(\d+) M(?:i)?B, (\d+) M(?:i)?B goal/);
    if (match) { report.sfuGc.collections = Number(match[1]); report.sfuGc.cumulativeCpuPercent = Number(match[2]); report.sfuGc.peakLiveHeapMiB = Math.max(report.sfuGc.peakLiveHeapMiB, Number(match[3])); report.sfuGc.lastHeapGoalMiB = Number(match[4]); }
  }
};
const apiKey = `capacity-${randomUUID()}`, apiSecret = randomBytes(40).toString('base64url');
const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>Local capacity fixture</title>'); });
let native, browser, child, closed, monitor, log;
let finished = false, tail = '', logBytes = 0, steadyAt;
let cancelled = false, logFailure = false, deadline;
const cancel = () => { cancelled = true; child?.kill('SIGTERM'); };
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
let inventoryErrors = 0, steadyFailures = 0, steadySamples = 0, peakParticipants = 0;
try {
  await new Promise(accept => server.listen(0, '127.0.0.1', accept));
  const httpPort = server.address().port;
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  native = await startLiveKit({ port, apiKey, apiSecret, webhookUrl: `http://127.0.0.1:${httpPort}/webhook`, env: { GOMEMLIMIT: values['sfu-memory'], GOMAXPROCS: String(report.host.availableCpus), GODEBUG: 'gctrace=1' }, onStderr: observeGc });
  const rooms = new RoomServiceClient(url, apiKey, apiSecret, { requestTimeout: 5, failover: false });
  const room = `capacity_${randomUUID()}`;
  await rooms.createRoom({ name: room, maxParticipants: attendees });
  const token = new AccessToken(apiKey, apiSecret, { identity: 'capacity-screen', ttl: '1h' });
  token.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: false, canPublishData: false, canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE] });
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${httpPort}`);
  await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
  await page.evaluate(async ({ url, token }) => {
    const sdk = window.LivekitClient;
    const room = new sdk.Room();
    window.capacityRoom = room;
    await room.connect(url, token, { autoSubscribe: false });
    for (const track of await sdk.createLocalTracks({ audio: true, video: { resolution: { width: 640, height: 360, frameRate: 15 } } })) await room.localParticipant.publishTrack(track, { videoCodec: 'h264' });
    const canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    const context = canvas.getContext('2d');
    setInterval(() => {
      context.fillStyle = '#162033'; context.fillRect(0, 0, 1280, 720);
      context.fillStyle = '#ffffff'; context.font = '32px sans-serif';
      context.fillText(`PeerPulse synthetic screen ${Date.now()}`, 40, 70);
      context.fillStyle = '#35b9a5'; context.fillRect((Date.now() / 10) % 1100, 160, 160, 400);
    }, 100);
    const track = new sdk.LocalVideoTrack(canvas.captureStream(10).getVideoTracks()[0]);
    await room.localParticipant.publishTrack(track, { source: sdk.Track.Source.ScreenShare, videoCodec: 'h264', simulcast: false, videoEncoding: { maxBitrate: 2_000_000, maxFramerate: 10 } });
  }, { url: url.replace('http:', 'ws:'), token: await token.toJwt() });
  assert(!cancelled, 'Capacity measurement cancelled');
  log = createWriteStream(resolve(directory, 'generator.log'), { flags: 'wx', mode: 0o600 });
  log.on('error', () => { logFailure = true; child?.kill('SIGKILL'); });
  child = spawn(cli, ['--legacy-auth', '--config', resolve(directory, 'empty.toml'), '--url', url, 'perf', 'load-test', '--room', room, '--video-publishers', String(publishers - 1), '--audio-publishers', String(publishers - 1), '--subscribers', String(attendees - publishers), '--duration', `${seconds}s`, '--num-per-second', String(ramp), '--layout', '4x4', '--video-codec', 'h264', '--video-resolution', 'high'], { env: { ...process.env, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret, LIVEKIT_URL: url, LIVEKIT_LEGACY_AUTH: '1', GOMEMLIMIT: '4GiB', GOMAXPROCS: String(report.host.availableCpus), NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const output of [child.stdout, child.stderr]) {
    output.pipe(log, { end: false });
    output.on('data', chunk => {
      logBytes += chunk.length;
      tail = (tail + chunk.toString()).slice(-262144);
      if (!steadyAt && tail.includes('Finished connecting to room, waiting')) steadyAt = Date.now();
      if (logBytes > 64 * 1024 * 1024) child.kill('SIGKILL');
    });
  }
  closed = new Promise(accept => { child.once('error', () => accept(-1)); child.once('close', code => accept(code)); });
  deadline = setTimeout(() => child.kill('SIGKILL'), (Math.ceil(attendees / ramp) + seconds + 90) * 1000);
  monitor = (async () => {
    while (!finished) {
      let participants = [];
      try { participants = await rooms.listParticipants(room); } catch { inventoryErrors++; }
      const active = participants.filter(participant => participant.state === ParticipantInfo_State.ACTIVE);
      const tracks = active.flatMap(participant => participant.tracks);
      const observation = { elapsedSeconds: Math.round((Date.now() - Date.parse(report.startedAt)) / 100) / 10, participants: active.length, publishers: active.filter(participant => participant.tracks.length > 0).length, tracks: tracks.length, screens: tracks.filter(track => track.source === TrackSource.SCREEN_SHARE).length, sfu: await sampleProcess(native.pid), generator: child.pid ? await sampleProcess(child.pid) : null };
      peakParticipants = Math.max(peakParticipants, active.length);
      if (steadyAt && Date.now() - steadyAt > 2000 && Date.now() - steadyAt < (seconds - 2) * 1000) {
        steadySamples++;
        if (observation.participants !== attendees || observation.publishers !== publishers || observation.tracks !== publishers * 2 + 1 || observation.screens !== 1) steadyFailures++;
      }
      if (report.samples.length < 1800) report.samples.push(observation);
      if (report.samples.length % 10 === 0) console.log(JSON.stringify({ phase: steadyAt ? 'steady' : 'ramp', participants: observation.participants, publishers: observation.publishers, tracks: observation.tracks }));
      await delay(1000);
    }
  })();
  const exit = await closed;
  clearTimeout(deadline);
  finished = true;
  await monitor;
  if (!log.destroyed) await new Promise(accept => log.end(accept));
  const total = stripVTControlCharacters(tail).split('\n').findLast(line => /Total\s/.test(line) && /\d+\/\d+/.test(line));
  const parsed = total?.replace(/[│┃|]/g, ' ').trim().match(/^Total\s+(\d+)\/(\d+)\s+(.+?)\s+(\d+)\s+\((\d+(?:\.\d+)?)%\)\s+(\d+)\s*$/);
  report.result = { exit, peakParticipants, steadySamples, steadyFailures, inventoryErrors, receivedTracks: parsed ? Number(parsed[1]) : null, expectedReceivedTracks: (publishers * 2 + 1) * (attendees - publishers), generatorExpectedTracks: parsed ? Number(parsed[2]) : null, aggregateBitrate: parsed?.[3] ?? null, droppedPackets: parsed ? Number(parsed[4]) : null, packetLossPercent: parsed ? Number(parsed[5]) : null, subscriberErrors: parsed ? Number(parsed[6]) : null };
  report.passed = !cancelled && !logFailure && exit === 0 && peakParticipants === attendees && steadySamples >= 3 && steadyFailures === 0 && inventoryErrors === 0 && report.result.receivedTracks === report.result.expectedReceivedTracks && report.result.packetLossPercent <= 1 && report.result.subscriberErrors === 0;
} catch (error) {
  await writeFile(resolve(directory, 'failure.log'), String(error?.stack ?? error).slice(0, 16000), { mode: 0o600 });
  report.failure = 'Benchmark setup or measurement failed; inspect private artifacts without publishing credentials or candidate addresses.';
} finally {
  finished = true;
  clearTimeout(deadline);
  child?.kill('SIGKILL');
  await closed;
  await monitor;
  if (log && !log.writableEnded && !log.destroyed) await new Promise(accept => log.end(accept));
  await Promise.allSettled([browser?.close(), native?.close(), new Promise(accept => server.close(accept))]);
  process.removeListener('SIGINT', cancel);
  process.removeListener('SIGTERM', cancel);
  report.cancelled = cancelled;
  report.finishedAt = new Date().toISOString();
  await writeFile(resolve(directory, 'sfu.log'), sfuDiagnostics, { mode: 0o600 });
  await writeFile(resolve(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
}
console.log(JSON.stringify({ passed: report.passed, result: report.result, report: resolve(directory, 'report.json') }, null, 2));
if (!report.passed) process.exitCode = 1;
