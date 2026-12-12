import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { AccessToken, ParticipantInfo_State, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { freePort, startLiveKit } from '../tests/livekit-server.ts';
import { MediaLoadGenerator } from './media-load-generator.mjs';
import { capacityHost, processSampler } from './capacity-metrics.mjs';
import { parseMediaTransportMetrics } from './media-transport-metrics.mjs';
import { deltaUdpCounters, readLinuxUdpCounters } from './udp-counters.mjs';
import { readProcessUdpQueues } from './udp-socket-queues.mjs';

const { values } = parseArgs({ options: { attendees: { type: 'string', default: '500' }, publishers: { type: 'string', default: '12' }, seconds: { type: 'string', default: '60' }, ramp: { type: 'string', default: '10' }, 'sfu-memory': { type: 'string', default: '8GiB' }, 'generator-shards': { type: 'string', default: '1' }, 'udp-batch-size': { type: 'string', default: '0' }, 'camera-quality': { type: 'string', default: 'high' }, 'browser-subscriber': { type: 'boolean', default: false }, 'sfu-cpuprofile': { type: 'boolean', default: false }, 'socket-queues': { type: 'boolean', default: false } } });
const attendees = Number(values.attendees), publishers = Number(values.publishers), seconds = Number(values.seconds), ramp = Number(values.ramp), shards = Number(values['generator-shards']), batchSize = Number(values['udp-batch-size']);
assert([attendees, publishers, seconds, ramp, shards].every(Number.isSafeInteger), 'Benchmark parameters must be integers');
assert(publishers >= 1 && publishers <= 12 && attendees > publishers + (values['browser-subscriber'] ? 1 : 0) && attendees <= 500, 'Use 1–12 publishers and at most 500 total attendees');
assert(seconds >= 10 && seconds <= 300 && ramp >= 1 && ramp <= 10, 'Use 10–300 steady seconds and 1–10 joins per second');
assert(['2GiB', '4GiB', '8GiB'].includes(values['sfu-memory']), 'Use an explicit 2GiB, 4GiB or 8GiB SFU Go memory target');
assert(shards >= 1 && shards <= 5 && shards < attendees, 'Use 1–5 generator processes');
assert([0, 16, 32, 64].includes(batchSize), 'Use disabled batching or an explicit batch of 16, 32 or 64 datagrams');
assert(['low', 'medium', 'high'].includes(values['camera-quality']), 'Use low, medium or high camera quality');
const browserCamera = values['camera-quality'] === 'low' ? { width: 320, height: 180, frameRate: 10 } : { width: 640, height: 360, frameRate: 15 };
const cli = resolve('.local/bin/lk');
assert.equal(execFileSync(cli, ['--version'], { encoding: 'utf8' }).trim(), 'lk version 2.20.2', 'Install the checksum-verified LiveKit CLI 2.20.2');
assert.equal(execFileSync(process.env.LIVEKIT_SERVER_BIN ?? 'livekit-server', ['--version'], { encoding: 'utf8' }).trim(), 'livekit-server version 1.13.11', 'Use the pinned LiveKit 1.13.11 server for reproducible measurements');
const directory = resolve('.local/capacity', `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
await mkdir(directory, { recursive: true, mode: 0o700 });
await writeFile(resolve(directory, 'empty.toml'), '', { mode: 0o600 });
const report = { version: 1, startedAt: new Date().toISOString(), host: capacityHost(), scenario: { attendees, publishers, subscribers: attendees - publishers, browserSubscriber: values['browser-subscriber'], sfuCpuProfile: values['sfu-cpuprofile'], socketQueues: values['socket-queues'], cameraTracks: publishers, microphoneTracks: publishers, screenTracks: 1, steadySeconds: seconds, rampPerSecond: ramp, generatorShards: shards, udpBatchSize: batchSize, udpBatchFlushMs: batchSize ? 1 : 0, cameraLayout: '4x4', cameraQuality: values['camera-quality'], browserCamera, videoCodec: 'h264', scope: 'isolated loopback SFU transport; synthetic media; administrative grants; application authorization is tested separately' }, tools: { livekit: '1.13.11', cli: '2.20.2' }, samples: [], passed: false };
if (values['socket-queues']) report.generatorUdp = { samples: [], errors: 0 };
const udpBefore = await readLinuxUdpCounters();
const sampleProcess = processSampler();
report.resourceTargets = { sfuGoMemory: values['sfu-memory'], generatorGoMemory: '4GiB', goSfuProcessors: report.host.availableCpus, goProcessorsPerGenerator: Math.max(1, Math.floor(report.host.availableCpus / shards)) };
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
let native, browser, closed, monitor, profilePromise;
const generators = [];
let finished = false, steadyAt;
let cancelled = false, deadline;
const cancel = () => { cancelled = true; generators.forEach(generator => generator.stop()); };
process.once('SIGINT', cancel);
process.once('SIGTERM', cancel);
let inventoryErrors = 0, steadyFailures = 0, steadySamples = 0, peakParticipants = 0;
try {
  await new Promise(accept => server.listen(0, '127.0.0.1', accept));
  const httpPort = server.address().port;
  const port = await freePort();
  const metricsPort = await freePort();
  const url = `http://127.0.0.1:${port}`;
  native = await startLiveKit({ port, apiKey, apiSecret, webhookUrl: `http://127.0.0.1:${httpPort}/webhook`, prometheusPort: metricsPort, debugPprof: values['sfu-cpuprofile'], env: { GOMEMLIMIT: values['sfu-memory'], GOMAXPROCS: String(report.host.availableCpus), GODEBUG: 'gctrace=1' }, onStderr: observeGc, batchSize });
  const scrape = async () => {
    const response = await fetch(`http://127.0.0.1:${metricsPort}/metrics`, { signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error('SFU transport metrics endpoint unavailable');
    return parseMediaTransportMetrics(await response.text());
  };
  report.sfuTransport = { before: await scrape(), after: null, scrapeErrors: 0 };
  const rooms = new RoomServiceClient(url, apiKey, apiSecret, { requestTimeout: 5, failover: false });
  const room = `capacity_${randomUUID()}`;
  await rooms.createRoom({ name: room, maxParticipants: attendees });
  const token = new AccessToken(apiKey, apiSecret, { identity: 'capacity-screen', ttl: '1h' });
  token.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: false, canPublishData: false, canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE] });
  browser = await chromium.launch({ channel: 'chrome', headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${httpPort}`);
  await page.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
  await page.evaluate(async ({ url, token, browserCamera }) => {
    const sdk = window.LivekitClient;
    const room = new sdk.Room();
    window.capacityRoom = room;
    await room.connect(url, token, { autoSubscribe: false });
    for (const track of await sdk.createLocalTracks({ audio: true, video: { resolution: browserCamera } })) await room.localParticipant.publishTrack(track, { videoCodec: 'h264' });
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
  }, { url: url.replace('http:', 'ws:'), token: await token.toJwt(), browserCamera });
  let viewer;
  if (values['browser-subscriber']) {
    const viewerToken = new AccessToken(apiKey, apiSecret, { identity: 'capacity-browser-receiver', ttl: '1h' });
    viewerToken.addGrant({ room, roomJoin: true, canSubscribe: true, canPublish: false, canPublishData: false });
    viewer = await browser.newPage();
    await viewer.addInitScript(() => {
      const Original = window.RTCPeerConnection;
      window.capacityPeerConnections = [];
      window.RTCPeerConnection = class extends Original {
        constructor(configuration) { super(configuration); window.capacityPeerConnections.push(this); }
      };
    });
    await viewer.goto(`http://127.0.0.1:${httpPort}`);
    await viewer.addScriptTag({ path: resolve('node_modules/livekit-client/dist/livekit-client.umd.js') });
    await viewer.evaluate(async ({ url, token }) => {
      const room = new window.LivekitClient.Room({ adaptiveStream: false });
      window.capacityViewerRoom = room;
      await room.connect(url, token, { autoSubscribe: true });
    }, { url: url.replace('http:', 'ws:'), token: await viewerToken.toJwt() });
    report.browserReceiver = { samples: [], errors: 0 };
  }
  assert(!cancelled, 'Capacity measurement cancelled');
  let remaining = attendees - 1 - (viewer ? 1 : 0), remainingPublishers = publishers - 1;
  for (let index = 0; index < shards; index++) {
    const connections = Math.ceil(remaining / (shards - index));
    const videoPublishers = Math.min(remainingPublishers, connections);
    generators.push(new MediaLoadGenerator({ cli, directory, index, url, room, publishers: videoPublishers, subscribers: connections - videoPublishers, seconds, ramp: ramp / shards, processors: report.resourceTargets.goProcessorsPerGenerator, cameraQuality: values['camera-quality'], apiKey, apiSecret }));
    remaining -= connections; remainingPublishers -= videoPublishers;
  }
  closed = Promise.all(generators.map(generator => generator.exit));
  deadline = setTimeout(() => generators.forEach(generator => generator.stop()), (Math.ceil(attendees / ramp) + seconds + 90) * 1000);
  monitor = (async () => {
    while (!finished) {
      let participants = [];
      try { participants = await rooms.listParticipants(room); } catch { inventoryErrors++; }
      const active = participants.filter(participant => participant.state === ParticipantInfo_State.ACTIVE);
      const tracks = active.flatMap(participant => participant.tracks);
      if (!steadyAt && generators.every(generator => generator.readyAt)) steadyAt = Math.max(...generators.map(generator => generator.readyAt));
      if (steadyAt && values['sfu-cpuprofile'] && !profilePromise) {
        const profileSeconds = Math.min(20, Math.max(5, seconds - 5));
        profilePromise = (async () => {
          try {
            const response = await fetch(`${url}/debug/pprof/profile?seconds=${profileSeconds}`, { signal: AbortSignal.timeout((profileSeconds + 10) * 1000) });
            if (!response.ok) throw new Error('pprof endpoint unavailable');
            const profile = Buffer.from(await response.arrayBuffer());
            if (profile.length < 100) throw new Error('pprof profile empty');
            await writeFile(resolve(directory, 'sfu.cpu.pprof'), profile, { mode: 0o600 });
            report.sfuProfile = { captured: true, seconds: profileSeconds, bytes: profile.length };
          } catch { report.sfuProfile = { captured: false, seconds: profileSeconds }; }
        })();
      }
      const processes = (await Promise.all(generators.map(generator => generator.pid ? sampleProcess(generator.pid) : null))).filter(Boolean);
      const generator = processes.length ? { cpuPercent: processes.reduce((sum, process) => sum + (process.cpuPercent ?? 0), 0), rssBytes: processes.reduce((sum, process) => sum + process.rssBytes, 0), fileDescriptors: processes.reduce((sum, process) => sum + process.fileDescriptors, 0) } : null;
      const observation = { elapsedSeconds: Math.round((Date.now() - Date.parse(report.startedAt)) / 100) / 10, participants: active.length, publishers: active.filter(participant => participant.tracks.length > 0).length, tracks: tracks.length, screens: tracks.filter(track => track.source === TrackSource.SCREEN_SHARE).length, sfu: await sampleProcess(native.pid), generator };
      if (steadyAt && report.generatorUdp && report.samples.length % 5 === 0) {
        try {
          const snapshots = await Promise.all(generators.map(item => readProcessUdpQueues(item.pid)));
          report.generatorUdp.samples.push({ elapsedSeconds: observation.elapsedSeconds, sockets: snapshots.reduce((sum, item) => sum + item.sockets, 0), queuedSockets: snapshots.reduce((sum, item) => sum + item.queuedSockets, 0), rxQueueBytes: snapshots.reduce((sum, item) => sum + item.rxQueueBytes, 0), peakRxQueueBytes: Math.max(0, ...snapshots.map(item => item.peakRxQueueBytes)), socketDrops: snapshots.reduce((sum, item) => sum + item.socketDrops, 0) });
        } catch { report.generatorUdp.errors++; }
      }
      if (report.samples.length % 5 === 0) {
        try { report.sfuTransport.after = await scrape(); } catch { report.sfuTransport.scrapeErrors++; }
        if (viewer) {
          try {
            const stats = await viewer.evaluate(async () => {
              const totals = { inboundTracks: 0, packetsReceived: 0, packetsLost: 0, bytesReceived: 0, framesDecoded: 0, jitterSum: 0 };
              for (const connection of window.capacityPeerConnections) {
                if (connection.connectionState !== 'connected') continue;
                for (const entry of (await connection.getStats()).values()) {
                  if (entry.type !== 'inbound-rtp' || entry.isRemote) continue;
                  totals.inboundTracks++;
                  totals.packetsReceived += entry.packetsReceived ?? 0;
                  totals.packetsLost += entry.packetsLost ?? 0;
                  totals.bytesReceived += entry.bytesReceived ?? 0;
                  totals.framesDecoded += entry.framesDecoded ?? 0;
                  totals.jitterSum += entry.jitter ?? 0;
                }
              }
              return totals;
            });
            report.browserReceiver.samples.push({ elapsedSeconds: observation.elapsedSeconds, ...stats });
          } catch { report.browserReceiver.errors++; }
        }
      }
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
  const exits = await closed;
  clearTimeout(deadline);
  finished = true;
  await monitor;
  await profilePromise;
  report.sfuTransport.after = await scrape();
  const results = await Promise.all(generators.map(generator => generator.finish()));
  const summaries = results.map(result => result.summary);
  const complete = summaries.every(Boolean);
  const packets = results.reduce((sum, result) => sum + result.packets, 0);
  const dropped = complete ? summaries.reduce((sum, summary) => sum + summary.dropped, 0) : null;
  const rows = results.reduce((sum, result) => sum + result.trackRows, 0);
  report.result = { exit: exits.every(exit => exit === 0) ? 0 : (exits.find(exit => exit !== 0) ?? -1), peakParticipants, steadySamples, steadyFailures, inventoryErrors,
    receivedTracks: complete ? summaries.reduce((sum, summary) => sum + summary.tracks, 0) : null,
    expectedReceivedTracks: (publishers * 2 + 1) * (attendees - publishers - (viewer ? 1 : 0)),
    generatorExpectedTracks: complete ? summaries.reduce((sum, summary) => sum + summary.expected, 0) : null,
    aggregateBitrate: complete ? summaries.map(summary => summary.bitrate).join(' + ') : null,
    receivedPackets: packets, droppedPackets: dropped,
    packetLossPercent: complete && packets + dropped > 0 ? dropped / (packets + dropped) * 100 : null,
    subscriberErrors: complete ? summaries.reduce((sum, summary) => sum + summary.errors, 0) : null,
    emptyTracks: results.reduce((sum, result) => sum + result.emptyTracks, 0), parsedTrackRows: rows, generatorResults: results,
  };
  const browserMeasured = !viewer || (report.browserReceiver.errors === 0 && report.browserReceiver.samples.some(sample => sample.inboundTracks >= publishers * 2 + 1 && sample.packetsReceived > 0));
  report.passed = !cancelled && (!values['sfu-cpuprofile'] || report.sfuProfile?.captured) && (!report.generatorUdp || report.generatorUdp.samples.length >= 2) && browserMeasured && !results.some(result => result.loggingFailed) && exits.every(exit => exit === 0) && peakParticipants === attendees && steadySamples >= 3 && steadyFailures === 0 && inventoryErrors === 0 && complete && report.result.receivedTracks === report.result.expectedReceivedTracks && rows === report.result.receivedTracks && report.result.emptyTracks === 0 && report.result.packetLossPercent <= 1 && report.result.subscriberErrors === 0;
} catch (error) {
  await writeFile(resolve(directory, 'failure.log'), String(error?.stack ?? error).slice(0, 16000), { mode: 0o600 });
  report.failure = 'Benchmark setup or measurement failed; inspect private artifacts without publishing credentials or candidate addresses.';
} finally {
  finished = true;
  clearTimeout(deadline);
  generators.forEach(generator => generator.stop());
  await closed;
  await monitor;
  await profilePromise;
  await Promise.allSettled(generators.map(generator => generator.finish()));
  await Promise.allSettled([browser?.close(), native?.close(), new Promise(accept => server.close(accept))]);
  process.removeListener('SIGINT', cancel);
  process.removeListener('SIGTERM', cancel);
  report.cancelled = cancelled;
  report.finishedAt = new Date().toISOString();
  report.hostUdp = { scope: 'host-wide Linux /proc/net/snmp; may include unrelated UDP traffic', delta: deltaUdpCounters(udpBefore, await readLinuxUdpCounters()) };
  await writeFile(resolve(directory, 'sfu.log'), sfuDiagnostics, { mode: 0o600 });
  await writeFile(resolve(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
}
console.log(JSON.stringify({ passed: report.passed, result: report.result, report: resolve(directory, 'report.json') }, null, 2));
if (!report.passed) process.exitCode = 1;
