import { Writable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { BoundedLogSink } from './bounded-sink.js';

class StalledDestination extends Writable {
  readonly records: string[] = [];
  release?: (error?: Error | null) => void;
  constructor() { super({ highWaterMark: 1 }); }
  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.records.push(chunk.toString());
    this.release = callback;
  }
}

it('bounds collector backpressure, counts drops, and resumes accepted records in order', async () => {
  const destination = new StalledDestination();
  const sink = new BoundedLogSink(destination, 6, 6);
  sink.write('one');
  sink.write('two');
  sink.write('six');
  for (let index = 0; index < 10_000; index++) sink.write('drop');
  expect(sink.statistics).toEqual({ queuedBytes: 6, droppedRecords: 10_000, droppedBytes: 40_000 });
  expect(destination.writableLength).toBe(3);
  destination.release!();
  await vi.waitFor(() => expect(destination.records).toEqual(['one', 'two']));
  destination.release!();
  await vi.waitFor(() => expect(destination.records).toEqual(['one', 'two', 'six']));
  destination.release!();
  await vi.waitFor(() => expect(sink.statistics.queuedBytes).toBe(0));
  destination.destroy();
});

it('measures UTF-8 bytes and drops oversized records before they enter the destination', () => {
  const destination = new StalledDestination();
  const sink = new BoundedLogSink(destination, 4, 4);
  sink.write('€€');
  sink.write('a');
  sink.write('€');
  sink.write('€');
  expect(sink.statistics).toEqual({ queuedBytes: 3, droppedRecords: 2, droppedBytes: 9 });
  expect(destination.records).toEqual(['a']);
  destination.destroy();
});

it('drops queued and future records on destination failure without interrupting application work', async () => {
  const destination = new StalledDestination();
  const sink = new BoundedLogSink(destination);
  sink.write('sent');
  sink.write('queued');
  destination.destroy(new Error('collector disconnected'));
  await vi.waitFor(() => expect(sink.statistics.droppedRecords).toBe(1));
  expect(() => sink.write('future')).not.toThrow();
  expect(sink.statistics).toEqual({ queuedBytes: 0, droppedRecords: 2, droppedBytes: 12 });
  expect(() => destination.emit('error', new Error('another failure'))).not.toThrow();
});
