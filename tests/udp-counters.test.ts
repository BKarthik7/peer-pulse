import { describe, expect, it } from 'vitest';
// @ts-expect-error The capacity harness executes this operator JavaScript module directly.
import { deltaUdpCounters, parseUdpCounters } from '../scripts/udp-counters.mjs';

describe('Linux UDP counters', () => {
  it('pairs named columns and reports their deltas without socket details', () => {
    const before = parseUdpCounters('Tcp: A B\nTcp: 1 2\nUdp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors\nUdp: 100 0 3 200 2 1 0 0 0\n');
    const after = parseUdpCounters('Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors\nUdp: 150 0 8 280 7 1 0 0 0\n');
    expect(deltaUdpCounters(before, after)).toMatchObject({ InDatagrams: 50, OutDatagrams: 80, InErrors: 5, RcvbufErrors: 5, SndbufErrors: 0 });
    expect(Object.keys(before)).toHaveLength(7);
  });

  it('rejects misaligned rows', () => {
    expect(() => parseUdpCounters('Udp: InDatagrams OutDatagrams\nUdp: 1\n')).toThrow(/columns do not match/);
  });
});
