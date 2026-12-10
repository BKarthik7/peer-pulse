import { expect, it } from 'vitest';
// @ts-expect-error Benchmark subprocesses execute as operator JavaScript modules.
import { parseMediaTransportMetrics } from '../scripts/media-transport-metrics.mjs';

it('aggregates SFU transport counters without retaining node or track labels', () => {
  const metrics = `# HELP livekit_packet_total Packets
livekit_packet_total{node_id="secret-node",direction="outgoing",transmission="initial"} 100
livekit_packet_total{node_id="other-node",direction="outgoing",transmission="initial"} 50
livekit_packet_total{direction="outgoing",transmission="retransmit",node_id="secret-node"} 7
livekit_packet_loss_total{direction="outgoing",source="CAMERA",node_id="secret-node"} 4
livekit_nack_total{direction="incoming",node_id="secret-node"} 3
livekit_rtx_capped_total{kind="video",node_id="secret-node"} 6
livekit_unrelated_total{node_id="secret-node"} 999
`;
  const result = parseMediaTransportMetrics(metrics);
  expect(result).toEqual({
    'livekit_packet_total:outgoing:initial:all': 150,
    'livekit_packet_total:outgoing:retransmit:all': 7,
    'livekit_packet_loss_total:outgoing:all:all': 4,
    'livekit_nack_total:incoming:all:all': 3,
    'livekit_rtx_capped_total:all:all:all': 6,
  });
  expect(JSON.stringify(result)).not.toContain('secret-node');
});
