import { expect, it, vi } from 'vitest';
import type { StructuredLogger } from '@peer-pulse/logging';
import type { MediaControl } from './media-control.js';
import type { MediaRepository } from './media.repository.js';
import { MediaRemovalService } from './media-removal.service.js';

function fixture(count: number) {
  const queue = Array.from({ length: count }, (_, index) => ({ sessionId: 'session', identity: String(index).padStart(4, '0') }));
  const repository = {
    removals: vi.fn(async (_tenant: string, cursor?: { identity: string }) => queue.filter(item => !cursor || item.identity > cursor.identity).slice(0, 20)),
    removed: vi.fn(async (_tenant: string, _session: string, identity: string) => { queue.splice(queue.findIndex(item => item.identity === identity), 1); }),
  };
  const removeParticipant = vi.fn(async (_room: string, _identity: string) => {});
  const logger = { failure: vi.fn() };
  const service = new MediaRemovalService(repository as unknown as MediaRepository, { rooms: { removeParticipant } } as unknown as MediaControl, logger as unknown as StructuredLogger);
  return { queue, repository, removeParticipant, logger, service };
}

it('continues past failed entries without retrying them in the same pass', async () => {
  const f = fixture(47);
  f.removeParticipant.mockImplementation(async (_room, identity) => {
    if (identity === '0000') throw new Error('Unavailable');
    if (identity === '0020') throw Object.assign(new Error('Already gone'), { code: 'not_found' });
  });
  await f.service.drain('tenant');
  expect(f.removeParticipant).toHaveBeenCalledTimes(47);
  expect(f.queue.map(item => item.identity)).toEqual(['0000']);
  expect(f.logger.failure).toHaveBeenCalledTimes(1);
  f.removeParticipant.mockImplementation(async () => {});
  await f.service.drain('tenant');
  expect(f.removeParticipant).toHaveBeenCalledTimes(48);
  expect(f.queue).toEqual([]);
});

it('shares concurrent tenant drains and allows at most four provider requests at once', async () => {
  const f = fixture(31);
  let active = 0;
  let peak = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  f.removeParticipant.mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await gate;
    active--;
  });
  const first = f.service.drain('tenant');
  const second = f.service.drain('tenant');
  expect(second).toBe(first);
  await vi.waitFor(() => expect(active).toBe(4));
  release();
  await Promise.all([first, second]);
  expect(peak).toBe(4);
  expect(f.removeParticipant).toHaveBeenCalledTimes(31);
  expect(f.queue).toEqual([]);
});

it('bounds each pass to 500 attempts and resumes durable work on the next pass', async () => {
  const f = fixture(505);
  await f.service.drain('tenant');
  expect(f.removeParticipant).toHaveBeenCalledTimes(500);
  expect(f.queue).toHaveLength(5);
  await f.service.drain('tenant');
  expect(f.queue).toEqual([]);
});

it('releases the in-process guard when reading the durable queue fails', async () => {
  const f = fixture(1);
  f.repository.removals.mockRejectedValueOnce(new Error('Database unavailable'));
  await expect(f.service.drain('tenant')).rejects.toThrow('Database unavailable');
  await f.service.drain('tenant');
  expect(f.queue).toEqual([]);
});
