import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { run } from './cluster.mjs';

/** Back up both identity and academic data, preserving SQL object/definer owners. */
export async function backupCluster({ settings, kubeconfig, context }) {
  const root = resolve('.local/backups');
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  const directory = resolve(
    root,
    `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`,
  );
  await mkdir(directory, { mode: 0o700 });
  const kubectl = resolve('.local/bin/kubectl');
  const prefix = [
    '--kubeconfig',
    kubeconfig,
    '--context',
    context,
    'exec',
    '-n',
    settings.namespace,
    `${settings.prefix}-postgres-0`,
    '--',
  ];
  const archives = [
    ['globals.sql', ['pg_dumpall', '-U', 'peerpulse_owner', '--globals-only']],
    ['peerpulse.dump', ['pg_dump', '-U', 'peerpulse_owner', '-d', 'peerpulse', '--format=custom']],
    ['keycloak.dump', ['pg_dump', '-U', 'peerpulse_owner', '-d', 'keycloak', '--format=custom']],
  ];
  const files = {};
  for (const [name, command] of archives) {
    const path = resolve(directory, name);
    const child = spawn(kubectl, [...prefix, ...command], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.on('data', () => {});
    const completed = new Promise((accept, reject) => {
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0
          ? accept()
          : reject(
              new Error(
                'Database backup failed; the incomplete directory has no completion manifest',
              ),
            ),
      );
    });
    await Promise.all([
      completed,
      pipeline(child.stdout, createWriteStream(path, { flags: 'wx', mode: 0o600 })),
    ]);
    let bytes = 0;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    if (!bytes) throw new Error('A database backup was empty');
    files[name] = {
      bytes,
      sha256: hash.digest('hex'),
    };
  }
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    postgresMajor: 18,
    namespace: settings.namespace,
    context,
    files,
  };
  await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(`Private database backup completed: ${directory}`);
  return directory;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const settings = JSON.parse(await readFile('.local/kubernetes/deployment.json', 'utf8'));
  const kubeconfig = resolve('.local/kubernetes/kubeconfig');
  const context = (
    await run(
      resolve('.local/bin/kubectl'),
      ['--kubeconfig', kubeconfig, 'config', 'current-context'],
      { capture: true },
    )
  ).trim();
  await backupCluster({ settings, kubeconfig, context });
}
