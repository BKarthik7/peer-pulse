import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const { GITHUB_OUTPUT: output } = process.env;
const changedFile = process.argv[2];
if (!changedFile) throw new Error('Pass the NUL-delimited changed-file list');

const changed = readFileSync(changedFile, 'utf8').split('\0').filter(Boolean);
// Gallery media changes only affect documentation. Code and configuration changes
// still run the complete suite, including changes to this filter itself.
const documentationAsset = (path) => /^docs\/media\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g|webp|mp4|json)$/.test(path);
const runFull = changed.length === 0 || changed.some((path) => !path.endsWith('.md') && !documentationAsset(path));

if (!runFull) {
  const broken = [];
  const markdown = changed.filter((path) => path.endsWith('.md'));
  if (changed.some(documentationAsset) && !markdown.includes('README.md')) markdown.push('README.md');
  for (const file of markdown) {
    if (!existsSync(file)) continue;
    const source = readFileSync(file, 'utf8');
    const targets = [
      ...Array.from(source.matchAll(/!?\[[^\]]+\]\(([^)]+)\)/g), (match) => match[1]),
      ...Array.from(source.matchAll(/(?:href|src)="([^"]+)"/g), (match) => match[1]),
    ];
    for (const link of targets) {
      const target = link.split('#')[0];
      if (!target || /^(?:https?:|mailto:|data:)/i.test(target)) continue;
      const path = resolve(dirname(file), decodeURIComponent(target));
      if (!existsSync(path)) broken.push(`${file}: ${link}`);
    }
  }
  if (broken.length) throw new Error(`Broken local documentation links:\n${broken.join('\n')}`);
  console.log(`Documentation check passed for ${markdown.length} Markdown file(s) and ${changed.length - markdown.length} media asset(s).`);
}

console.log(`Full validation: ${runFull}`);
if (output) appendFileSync(output, `run_full=${runFull}\n`);
