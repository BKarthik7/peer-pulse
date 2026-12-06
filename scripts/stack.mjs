import { spawnSync } from 'node:child_process';

const configured = spawnSync(process.execPath, ['scripts/stack-config.mjs'], { stdio: 'inherit' });
if (configured.status !== 0) process.exit(configured.status ?? 1);
const result = spawnSync(
  'docker',
  [
    'compose',
    '--env-file',
    '.local/stack/compose.env',
    '--project-name',
    process.env.COMPOSE_PROJECT_NAME ?? 'peer-pulse',
    '-f',
    'compose.yaml',
    ...process.argv.slice(2),
  ],
  { stdio: 'inherit' },
);
if (result.error)
  process.stderr.write(
    'Docker Engine with Docker Compose is required. Configuration was preserved in .local/stack.\n',
  );
process.exit(result.status ?? 1);
