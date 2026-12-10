/** Keep only numeric SFU transport counters; raw labels can expose node IDs. */
export function parseMediaTransportMetrics(body) {
  const names = new Set(['livekit_packet_total', 'livekit_packet_loss_total', 'livekit_nack_total', 'livekit_pli_total', 'livekit_node_packet_total', 'livekit_rtx_capped_total']);
  const totals = {};
  for (const line of body.split('\n')) {
    const match = /^(livekit_(?:packet_total|packet_loss_total|nack_total|pli_total|node_packet_total|rtx_capped_total))(?:\{([^}]*)\})?\s+([\d.eE+-]+)$/.exec(line);
    if (!match || !names.has(match[1])) continue;
    const direction = /(?:^|,)direction="(incoming|outgoing)"/.exec(match[2] ?? '')?.[1] ?? 'all';
    const transmission = /(?:^|,)transmission="(initial|retransmit)"/.exec(match[2] ?? '')?.[1] ?? 'all';
    const type = /(?:^|,)type="(dropped)"/.exec(match[2] ?? '')?.[1] ?? 'all';
    const key = `${match[1]}:${direction}:${transmission}:${type}`;
    const value = Number(match[3]);
    if (Number.isFinite(value)) totals[key] = (totals[key] ?? 0) + value;
  }
  return totals;
}
