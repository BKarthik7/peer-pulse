import { describe, expect, it } from 'vitest';
// @ts-expect-error The capacity harness executes this operator JavaScript module directly.
import { parseUdpSocketTable } from '../scripts/udp-socket-queues.mjs';

describe('Linux UDP socket table', () => {
  it('keeps only queue and drop counters keyed by socket inode', () => {
    const table = 'sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode ref pointer drops\n' +
      '1: 0100007F:1234 00000000:0000 07 00000000:00000300 00:00000000 00000000 1000 0 12345 2 0000000000000000 7\n';
    const sockets = parseUdpSocketTable(table);
    expect(sockets.get('12345')).toEqual({ rxQueueBytes: 768, drops: 7 });
    expect(JSON.stringify([...sockets])).not.toContain('0100007F');
  });
});
