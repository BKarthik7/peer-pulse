import type { ServerResponse } from 'node:http';

/** Respect HTTP backpressure and release the export transaction when a reader leaves. */
export async function writeCsvChunk(response: ServerResponse, chunk: string): Promise<void> {
  if (response.destroyed) throw new Error('CSV reader disconnected');
  if (response.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      response.off('drain', drained);
      response.off('close', closed);
      response.off('error', failed);
    };
    const drained = () => { cleanup(); resolve(); };
    const failed = (error: Error) => { cleanup(); reject(error); };
    const closed = () => failed(new Error('CSV reader disconnected'));
    const timer = setTimeout(() => failed(new Error('CSV reader stalled')), 5000);
    response.once('drain', drained);
    response.once('close', closed);
    response.once('error', failed);
    if (response.destroyed) closed();
  });
}
