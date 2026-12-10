import { expect, it } from 'vitest';
// @ts-expect-error Benchmark subprocesses execute as operator JavaScript modules.
import { parseLoadSummary } from '../scripts/media-load-generator.mjs';

it('preserves measured losses and external-publisher track counts from the pinned CLI format', () => {
  expect(parseLoadSummary('│ Total │ 12200/10736 │ 42.7mbps (87.5kbps avg) │ 1461236 (45.864%) │ 0 │\n')).toEqual({ tracks: 12200, expected: 10736, bitrate: '42.7mbps (87.5kbps avg)', dropped: 1461236, lossPercent: 45.864, errors: 0 });
  expect(parseLoadSummary('│ Total │ 119/68 │ 16.7mbps (981.2kbps avg) │ 0 (0%) │ 0 │\n')?.lossPercent).toBe(0);
  expect(parseLoadSummary('connection failed')).toBeNull();
  expect(parseLoadSummary('│ Total │ 0/68 │ 0bps │ - │ 17 │\n')).toBeNull();
});
