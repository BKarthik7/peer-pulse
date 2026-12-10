import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error Native operator scripts are exercised without compiling them.
import { verifyBackup } from '../scripts/verify-backup.mjs';

it('rejects tampered or publicly readable archives before restore', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-backup-'));
  try {
    await chmod(directory, 0o700);
    const files = Object.fromEntries(['globals.sql', 'peerpulse.dump', 'keycloak.dump'].map(name => [name, { bytes: 4, sha256: createHash('sha256').update('test').digest('hex') }]));
    for (const name of Object.keys(files)) await writeFile(join(directory, name), 'test', { mode: 0o600 });
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({ version: 1, postgresMajor: 18, files }), { mode: 0o600 });
    await expect(verifyBackup(directory)).resolves.toMatchObject({ postgresMajor: 18 });
    await writeFile(join(directory, 'peerpulse.dump'), 'lost');
    await expect(verifyBackup(directory)).rejects.toThrow('integrity');
    await writeFile(join(directory, 'peerpulse.dump'), 'test');
    await chmod(join(directory, 'globals.sql'), 0o644);
    await expect(verifyBackup(directory)).rejects.toThrow('private regular files');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
