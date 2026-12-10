import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { availableParallelism, cpus, freemem, release, totalmem } from 'node:os';

export function capacityHost() {
  return { platform: process.platform, release: release(), cpuModel: cpus()[0]?.model, visibleCpus: cpus().length, availableCpus: availableParallelism(), totalMemoryBytes: totalmem(), freeMemoryBytes: freemem(), node: process.version, sameHostGenerator: true };
}

/** Linux counters measure SFU and generator separately; 100% CPU is one core. */
export function processSampler() {
  if (process.platform !== 'linux') throw new Error('Capacity measurements currently require Linux /proc');
  const ticks = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
  const previous = new Map();
  return async pid => {
    try {
      const [stat, status, descriptors] = await Promise.all([readFile(`/proc/${pid}/stat`, 'utf8'), readFile(`/proc/${pid}/status`, 'utf8'), readdir(`/proc/${pid}/fd`)]);
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const cpuTicks = Number(fields[11]) + Number(fields[12]);
      const now = performance.now();
      const before = previous.get(pid);
      previous.set(pid, { cpuTicks, now });
      return { cpuPercent: before ? Math.round((cpuTicks - before.cpuTicks) / ticks / ((now - before.now) / 1000) * 1000) / 10 : null, rssBytes: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024, fileDescriptors: descriptors.length };
    } catch { return null; }
  };
}
