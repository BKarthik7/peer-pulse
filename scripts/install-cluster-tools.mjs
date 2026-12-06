import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';

if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('The verified local cluster profile currently supports Linux amd64');
const directory = resolve('.local/bin');
const downloads = resolve('.local/tool-downloads');
await mkdir(directory, { recursive: true });
await mkdir(downloads, { recursive: true });
const run = (command, args) => new Promise((accept, reject) => {
  const child = spawn(command, args, { stdio: 'inherit' });
  child.once('error', reject);
  child.once('exit', code => code === 0 ? accept() : reject(new Error(`${command} exited with status ${code}`)));
});
const artifacts = [
  { name: 'kind', version: '0.33.0', url: 'https://github.com/kubernetes-sigs/kind/releases/download/v0.33.0/kind-linux-amd64', sha: 'aee6151561422756b764a4ae28e7f44cda5af5a9eead3cc9985112b1de8d8e0d' },
  { name: 'kubectl', version: '1.36.4', url: 'https://dl.k8s.io/release/v1.36.4/bin/linux/amd64/kubectl', sha: '8b8f088da2dab964f853b38464033b1be15ede2839eca751482357c45abdd05a' },
  { name: 'helm', version: '4.3.2', url: 'https://get.helm.sh/helm-v4.3.2-linux-amd64.tar.gz', sha: 'd1c0278d46beab79582d7e50f5b3dc206944ba8e577cde618513fd07daa53983', archive: true },
];
for (const artifact of artifacts) {
  const file = resolve(downloads, `${artifact.name}-${artifact.version}${artifact.archive ? '.tar.gz' : '.download'}`);
  await run('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', '--output', file, artifact.url]);
  const hash = createHash('sha256').update(await readFile(file)).digest('hex');
  if (hash !== artifact.sha) throw new Error(`Checksum verification failed for ${artifact.name}`);
  if (artifact.archive) await run('tar', ['-xzf', file, '--strip-components=1', '-C', directory, 'linux-amd64/helm']);
  else await rename(file, resolve(directory, artifact.name));
  await chmod(resolve(directory, artifact.name), 0o755);
  console.log(`Installed checksum-verified ${artifact.name} ${artifact.version} in .local/bin`);
}
