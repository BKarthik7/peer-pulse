import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('Unable to reserve a test port'));
      server.close(() => resolve(address.port));
    });
  });
}

export async function startLiveKit(options: { port: number; apiKey: string; apiSecret: string; webhookUrl: string; env?: NodeJS.ProcessEnv; onStderr?: (chunk: string) => void; batchSize?: number; prometheusPort?: number; debugPprof?: boolean }) {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-livekit-tests-'));
  const configuration = join(directory, 'livekit.json');
  const tcpPort = await freePort();
  // Native browser fixtures use only the real loopback interface. Rewriting both
  // Ethernet and loopback sockets to 127.0.0.1 makes UDP selection depend on interface order.
  // LiveKit's UDP multiplexer may use the same numeric port as TCP signaling.
  await writeFile(configuration, JSON.stringify({ port: options.port, ...(options.prometheusPort ? { prometheus_port: options.prometheusPort } : {}), room: { max_participants: 500, empty_timeout: 120, departure_timeout: 30 }, rtc: { tcp_port: tcpPort, udp_port: options.port, ...(options.batchSize ? { batch_io: { batch_size: options.batchSize, max_flush_interval: '1ms' } } : {}), use_external_ip: false, enable_loopback_candidate: true, ips: { includes: ['127.0.0.1/32'] }, stun_servers: [`127.0.0.1:${tcpPort}`] }, turn: { enabled: true, udp_port: tcpPort, domain: 'localhost', allow_restricted_peer_cidrs: ['127.0.0.1/32'] }, keys: { [options.apiKey]: options.apiSecret }, webhook: { api_key: options.apiKey, urls: [options.webhookUrl] }, logging: { level: 'warn' } }));
  const child = spawn(process.env.LIVEKIT_SERVER_BIN ?? 'livekit-server', ['--bind', '127.0.0.1', '--node-ip', '127.0.0.1', '--config', configuration, ...(options.debugPprof ? ['--dev'] : [])], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...options.env } });
  let output = '';
  let spawnError: Error | undefined;
  child.on('error', error => { spawnError = error; });
  child.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-8000); });
  child.stderr.on('data', chunk => { output = (output + String(chunk)).slice(-8000); options.onStderr?.(String(chunk)); });
  const closed = new Promise<void>(resolve => { child.once('close', () => resolve()); });
  const close = async () => {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(force);
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const deadline = Date.now() + 10_000;
    while (true) {
      if (spawnError) throw new Error('Media tests require LIVEKIT_SERVER_BIN or livekit-server on PATH. See README.md.');
      if (child.exitCode !== null) throw new Error(`LiveKit test server exited: ${output.slice(-1000)}`);
      try { if ((await fetch(`http://127.0.0.1:${options.port}`, { signal: AbortSignal.timeout(500) })).ok) break; } catch {}
      if (Date.now() > deadline) throw new Error(`LiveKit test server readiness timed out: ${output.slice(-1000)}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  } catch (error) { await close(); throw error; }
  return { close, pid: child.pid! };
}
