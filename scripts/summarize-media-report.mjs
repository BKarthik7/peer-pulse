import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [source, destination] = process.argv.slice(2);
assert(source && destination, 'Usage: node scripts/summarize-media-report.mjs <private-report> <public-summary>');
const raw = await readFile(source);
const report = JSON.parse(raw);
assert.equal(report.version, 1);
const peak = key => Math.max(0, ...report.samples.map(sample => sample[key]?.cpuPercent ?? 0));
const memory = key => Math.max(0, ...report.samples.map(sample => sample[key]?.rssBytes ?? 0));
const receiverSamples = report.browserReceiver?.samples ?? [];
const firstFullReceiver = receiverSamples.find(sample => sample.inboundTracks === report.scenario.publishers * 2 + 1);
const lastReceiver = receiverSamples.at(-1);
const receivedSinceFull = firstFullReceiver && lastReceiver ? lastReceiver.packetsReceived - firstFullReceiver.packetsReceived : null;
const lostSinceFull = firstFullReceiver && lastReceiver ? lastReceiver.packetsLost - firstFullReceiver.packetsLost : null;
const summary = {
  version: 1,
  startedAt: report.startedAt,
  finishedAt: report.finishedAt,
  originalReportSha256: createHash('sha256').update(raw).digest('hex'),
  host: report.host,
  scenario: report.scenario,
  tools: report.tools,
  resourceTargets: report.resourceTargets,
  sfuGc: report.sfuGc,
  sfuProfile: report.sfuProfile,
  sfuTransport: report.sfuTransport,
  hostUdp: report.hostUdp,
  generatorUdp: report.generatorUdp && {
    samples: report.generatorUdp.samples.length,
    errors: report.generatorUdp.errors,
    peakSockets: Math.max(0, ...report.generatorUdp.samples.map(sample => sample.sockets)),
    peakQueuedSockets: Math.max(0, ...report.generatorUdp.samples.map(sample => sample.queuedSockets)),
    peakRxQueueBytes: Math.max(0, ...report.generatorUdp.samples.map(sample => sample.rxQueueBytes)),
    peakSingleSocketRxQueueBytes: Math.max(0, ...report.generatorUdp.samples.map(sample => sample.peakRxQueueBytes)),
    peakSocketDrops: Math.max(0, ...report.generatorUdp.samples.map(sample => sample.socketDrops)),
  },
  browserReceiver: report.browserReceiver && {
    errors: report.browserReceiver.errors,
    samples: receiverSamples.length,
    peakInboundTracks: Math.max(0, ...receiverSamples.map(sample => sample.inboundTracks)),
    firstFull: firstFullReceiver,
    last: lastReceiver,
    packetLossPercentSinceFull: receivedSinceFull !== null && lostSinceFull !== null && receivedSinceFull + lostSinceFull > 0 ? lostSinceFull / (receivedSinceFull + lostSinceFull) * 100 : null,
  },
  resources: { sfuPeakCpuPercent: peak('sfu'), sfuPeakRssBytes: memory('sfu'), generatorPeakCpuPercent: peak('generator'), generatorPeakRssBytes: memory('generator') },
  result: report.result && {
    exit: report.result.exit,
    peakParticipants: report.result.peakParticipants,
    steadySamples: report.result.steadySamples,
    steadyFailures: report.result.steadyFailures,
    inventoryErrors: report.result.inventoryErrors,
    receivedTracks: report.result.receivedTracks,
    expectedReceivedTracks: report.result.expectedReceivedTracks,
    receivedPackets: report.result.receivedPackets,
    droppedPackets: report.result.droppedPackets,
    packetLossPercent: report.result.packetLossPercent,
    subscriberErrors: report.result.subscriberErrors,
    emptyTracks: report.result.emptyTracks,
    parsedTrackRows: report.result.parsedTrackRows,
  },
  passed: report.passed,
  cancelled: report.cancelled,
  failure: report.failure,
};
await writeFile(destination, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ passed: summary.passed, result: summary.result, summary: destination }));
