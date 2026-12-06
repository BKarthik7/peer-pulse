import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { checkMediaLogs } from './check-media-logs.mjs';

const project = `peer-pulse-verify-${process.pid}-${Date.now().toString(36)}`;
const args = [
  'compose',
  '--env-file',
  '.local/stack/compose.env',
  '--project-name',
  project,
  '-f',
  'compose.yaml',
  '-f',
  'deploy/compose.validation.yaml',
];
const run = (command, parameters) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, parameters, {
      stdio: 'inherit',
      env: { ...process.env, PEERPULSE_VALIDATION_PROJECT: project },
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with status ${code}`)),
    );
  });
await run(process.execPath, ['scripts/stack-config.mjs']);
const state = JSON.parse(await readFile('.local/stack/state.json', 'utf8'));
if (process.env.GITHUB_ACTIONS) {
  for (const [key, value] of Object.entries(state))
    if (/password|secret/i.test(key) && typeof value === 'string')
      console.log(`::add-mask::${value}`);
  for (const tenant of state.tenants)
    for (const user of tenant.users) console.log(`::add-mask::${user.password}`);
}
try {
  await run('docker', [...args, 'config', '--quiet']);
  await run('docker', [...args, 'up', '-d', '--build', '--wait', '--wait-timeout', '300']);
  await run(process.execPath, ['tests/stack-browser.mjs']);
  process.env.STACK_MEDIA_RELAY = '1';
  await run(process.execPath, ['tests/stack-browser.mjs']);
  console.log('Forced self-hosted TURN screen playback passed.');
  await checkMediaLogs(state.publicUrl, async () => {
    const { stdout } = await promisify(execFile)('docker', [...args, 'logs', '--no-color'], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  });
  console.log('Self-hosted stack validation passed.');
} catch (error) {
  console.error('Self-hosted stack validation failed; collecting service diagnostics.');
  try {
    await run('docker', [...args, 'logs', '--no-color', '--tail', '100']);
  } catch {}
  process.exitCode = 1;
} finally {
  // The unique validation project never names the developer's persistent volumes.
  try {
    await run('docker', [...args, 'down', '--volumes', '--remove-orphans', '--timeout', '15']);
  } catch {
    process.exitCode = 1;
  }
}
