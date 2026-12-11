import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export function parseLoadSummary(output) {
  const total = stripVTControlCharacters(output).split('\n').findLast(line => /Total\s/.test(line) && /\d+\/\d+/.test(line));
  const parsed = total?.replace(/[│┃|]/g, ' ').trim().match(/^Total\s+(\d+)\/(\d+)\s+(.+?)\s+(\d+)\s+\((\d+(?:\.\d+)?)%\)\s+(\d+)\s*$/);
  return parsed ? { tracks: Number(parsed[1]), expected: Number(parsed[2]), bitrate: parsed[3], dropped: Number(parsed[4]), lossPercent: Number(parsed[5]), errors: Number(parsed[6]) } : null;
}

/** One independently measured CLI process; credentials stay in its environment. */
export class MediaLoadGenerator {
  #options; #child; #log; #tail = ''; #bytes = 0; #failed = false;
  #packets = 0; #rows = 0; #emptyTracks = 0;
  readyAt;
  exit;

  constructor(options) {
    this.#options = options;
    const { cli, directory, index, url, room, publishers, subscribers, seconds, ramp, processors, cameraQuality = 'high', apiKey, apiSecret } = options;
    this.#log = createWriteStream(resolve(directory, `generator-${index}.log`), { flags: 'wx', mode: 0o600 });
    this.#log.on('error', () => { this.#failed = true; this.stop(); });
    this.#child = spawn(cli, ['--legacy-auth', '--config', resolve(directory, 'empty.toml'), '--url', url, 'perf', 'load-test', '--room', room, '--identity-prefix', `capacity-${index}`, '--video-publishers', String(publishers), '--audio-publishers', String(publishers), '--subscribers', String(subscribers), '--duration', `${seconds}s`, '--num-per-second', String(ramp), '--layout', '4x4', '--video-codec', 'h264', '--video-resolution', cameraQuality], {
      env: { ...process.env, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret, LIVEKIT_URL: url, LIVEKIT_LEGACY_AUTH: '1', GOMEMLIMIT: '4GiB', GOMAXPROCS: String(processors), NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Parse stdout and stderr separately: interleaving fragments corrupts table rows.
    for (const output of [this.#child.stdout, this.#child.stderr]) {
      output.setEncoding('utf8');
      output.pipe(this.#log, { end: false });
      let pending = '';
      output.on('data', chunk => {
        this.#bytes += Buffer.byteLength(chunk);
        this.#tail = (this.#tail + chunk).slice(-262144);
        if (!this.readyAt && this.#tail.includes('Finished connecting to room, waiting')) this.readyAt = Date.now();
        if (this.#bytes > 64 * 1024 * 1024) { this.#failed = true; this.stop(); }
        const lines = (pending + chunk).split('\n'); pending = lines.pop().slice(-16000);
        for (const line of lines) {
          const fields = stripVTControlCharacters(line).split(/[│┃|]/).slice(1, -1).map(field => field.trim());
          if (fields.length === 6 && ['audio', 'video'].includes(fields[2]) && /^\d+$/.test(fields[3])) {
            const packets = Number(fields[3]);
            this.#packets += packets; this.#rows++; if (!packets) this.#emptyTracks++;
          }
        }
      });
    }
    this.exit = new Promise(accept => { this.#child.once('error', () => accept(-1)); this.#child.once('close', code => accept(code)); });
  }

  get pid() { return this.#child.pid; }
  stop() { this.#child.kill('SIGKILL'); }

  async finish() {
    const exit = await this.exit;
    if (!this.#log.writableEnded && !this.#log.destroyed) await new Promise(accept => this.#log.end(accept));
    const summary = parseLoadSummary(this.#tail);
    const publisherOnly = this.#options.subscribers === 0;
    return { exit, loggingFailed: this.#failed, summary: summary ?? (publisherOnly ? { tracks: 0, expected: 0, dropped: 0, lossPercent: 0, errors: 0, bitrate: 'publisher-only' } : null), packets: this.#packets, trackRows: this.#rows, emptyTracks: this.#emptyTracks };
  }
}
