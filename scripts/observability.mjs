import { spawn } from 'node:child_process';
import { configureObservability } from './observability-config.mjs';

const [action, ...extra] = process.argv.slice(2);
if (!['up', 'down', 'logs'].includes(action)) throw new Error('Use observability up, down or logs');
const run = (command, args) => new Promise((accept, reject) => {
  const child = spawn(command, args, { stdio: 'inherit' });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? accept() : reject(new Error('Observability command failed')));
});
if (action === 'up') {
  await run(process.execPath, ['scripts/stack-config.mjs']);
  await configureObservability();
}
await run('docker', ['compose', '--env-file', '.local/stack/compose.env', '--env-file', '.local/observability/compose.env', '-f', 'compose.yaml', '-f', 'deploy/compose.observability.yaml', action, ...extra]);
