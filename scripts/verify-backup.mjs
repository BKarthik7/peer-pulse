import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/** Validate the completion manifest and every private archive before any restore. */
export async function verifyBackup(directory) {
  const root = await lstat(directory);
  assert(root.isDirectory() && (root.mode & 0o077) === 0, 'Backup directory must be private');
  const names = ['globals.sql', 'peerpulse.dump', 'keycloak.dump'];
  for (const name of ['manifest.json', ...names]) {
    const file = await lstat(resolve(directory, name));
    assert(file.isFile() && (file.mode & 0o077) === 0, 'Backup files must be private regular files');
  }
  const manifest = JSON.parse(await readFile(resolve(directory, 'manifest.json'), 'utf8'));
  assert(manifest.version === 1 && manifest.postgresMajor === 18, 'Unsupported backup format');
  assert.deepEqual(Object.keys(manifest.files).sort(), [...names].sort(), 'Incomplete backup manifest');
  for (const name of names) {
    const expected = manifest.files[name];
    assert(Number.isSafeInteger(expected.bytes) && expected.bytes > 0 && /^[a-f0-9]{64}$/.test(expected.sha256), 'Invalid archive metadata');
    let bytes = 0;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(resolve(directory, name))) {
      bytes += chunk.length;
      hash.update(chunk);
    }
    assert(bytes === expected.bytes && hash.digest('hex') === expected.sha256, 'Backup integrity check failed');
  }
  return manifest;
}
