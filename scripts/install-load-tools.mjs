import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

assert(process.platform === 'linux' && process.arch === 'x64', 'The pinned benchmark installer currently supports Linux x86-64');
const archiveName = 'lk_2.20.2_linux_amd64.tar.gz';
const expected = '41c390c706c4423d02c514918bcbcad2da0d1336d06ac7d62f74e04392925c0b';
const root = resolve('.local/downloads');
await mkdir(root, { recursive: true, mode: 0o700 });
const directory = await mkdtemp(resolve(root, 'load-tools-'));
try {
  const response = await fetch(`https://github.com/livekit/livekit-cli/releases/download/v2.20.2/${archiveName}`, { signal: AbortSignal.timeout(120000) });
  assert(response.ok, 'Unable to download the pinned benchmark tool');
  const content = Buffer.from(await response.arrayBuffer());
  assert.equal(createHash('sha256').update(content).digest('hex'), expected, 'Benchmark archive checksum mismatch');
  const archive = resolve(directory, archiveName);
  await writeFile(archive, content, { mode: 0o600 });
  execFileSync('tar', ['-xzf', archive, '-C', directory, 'lk'], { stdio: 'pipe' });
  await chmod(resolve(directory, 'lk'), 0o755);
  assert.equal(execFileSync(resolve(directory, 'lk'), ['--version'], { encoding: 'utf8' }).trim(), 'lk version 2.20.2');
  await mkdir(resolve('.local/bin'), { recursive: true });
  await rename(resolve(directory, 'lk'), resolve('.local/bin/lk'));
  console.log('Installed checksum-verified LiveKit CLI 2.20.2 for local capacity measurements.');
} finally { await rm(directory, { recursive: true, force: true }); }
