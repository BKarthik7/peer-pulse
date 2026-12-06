import type { Writable } from 'node:stream';
import type { LogSink } from './index.js';

/** Keeps a stalled log collector from consuming unbounded application memory. */
export class BoundedLogSink implements LogSink {
  private readonly queue: Array<{ line: string; bytes: number }> = [];
  private bufferedBytes = 0;
  private blocked = false;
  private failed = false;
  private droppedRecords = 0;
  private droppedBytes = 0;

  constructor(
    private readonly destination: Writable,
    private readonly maximumQueuedBytes = 256 * 1024,
    private readonly maximumRecordBytes = 64 * 1024,
  ) {
    if (!Number.isSafeInteger(maximumQueuedBytes) || maximumQueuedBytes < 0 ||
        !Number.isSafeInteger(maximumRecordBytes) || maximumRecordBytes < 1) {
      throw new RangeError('Log buffer limits must be bounded nonnegative byte counts');
    }
    destination.on('drain', this.drain);
    destination.on('error', this.fail);
    destination.once('close', this.fail);
  }

  get statistics(): Readonly<{ queuedBytes: number; droppedRecords: number; droppedBytes: number }> {
    return { queuedBytes: this.bufferedBytes, droppedRecords: this.droppedRecords, droppedBytes: this.droppedBytes };
  }

  write(line: string): void {
    const bytes = Buffer.byteLength(line);
    if (!bytes) return;
    if (this.failed || bytes > this.maximumRecordBytes) {
      this.drop(bytes);
    } else if (this.blocked) {
      if (this.bufferedBytes + bytes > this.maximumQueuedBytes) this.drop(bytes);
      else {
        this.queue.push({ line, bytes });
        this.bufferedBytes += bytes;
      }
    } else this.send(line, bytes);
  }

  private drop(bytes: number): void {
    this.droppedRecords++;
    this.droppedBytes += bytes;
  }

  private send(line: string, bytes: number): void {
    try {
      // A false result still means this record was accepted by the stream.
      this.blocked = !this.destination.write(line);
    } catch {
      this.drop(bytes);
      this.fail();
    }
  }

  private readonly drain = (): void => {
    if (this.failed) return;
    this.blocked = false;
    while (!this.blocked && this.queue.length) {
      const record = this.queue.shift()!;
      this.bufferedBytes -= record.bytes;
      this.send(record.line, record.bytes);
    }
  };

  private readonly fail = (): void => {
    this.failed = true;
    for (const record of this.queue) this.drop(record.bytes);
    this.queue.length = 0;
    this.bufferedBytes = 0;
    this.destination.off('drain', this.drain);
    // Keep the error listener: subsequent destination failures must remain harmless.
  };
}
