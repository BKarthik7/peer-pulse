import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const { GITHUB_OUTPUT: output } = process.env;
const changedFile = process.argv[2];
if (!changedFile) throw new Error('Pass the NUL-delimited changed-file list');

const changed = readFileSync(changedFile, 'utf8').split('\0').filter(Boolean);
// No known base (or no changed files) takes the safe full-check path.
const runFull = changed.length === 0 || changed.some((path) => !path.endsWith('.md'));

if (!runFull) {
  const broken = [];
  for (const file of changed) {
    if (!existsSync(file)) continue;
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/!?\[[^\]]+\]\(([^)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^(?:https?:|mailto:)/i.test(target)) continue;
      const path = resolve(dirname(file), decodeURIComponent(target));
      if (!existsSync(path)) broken.push(`${file}: ${match[1]}`);
    }
  }
  if (broken.length) throw new Error(`Broken local documentation links:\n${broken.join('\n')}`);
  console.log(`Documentation check passed for ${changed.length} Markdown file(s).`);
}

console.log(`Full validation: ${runFull}`);
if (output) appendFileSync(output, `run_full=${runFull}\n`);
