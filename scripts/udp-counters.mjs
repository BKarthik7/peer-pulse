import { readFile } from 'node:fs/promises';

/** Numeric, host-wide UDP counters from Linux; no addresses or socket identities. */
export function parseUdpCounters(snmp) {
  const lines = snmp.split('\n').filter(line => line.startsWith('Udp:'));
  if (lines.length !== 2) throw new Error('Expected a Linux UDP SNMP header and values row');
  const names = lines[0].slice(4).trim().split(/\s+/);
  const values = lines[1].slice(4).trim().split(/\s+/);
  if (names.length !== values.length) throw new Error('Linux UDP SNMP columns do not match');
  const counters = {};
  for (const name of ['InDatagrams', 'OutDatagrams', 'InErrors', 'RcvbufErrors', 'SndbufErrors', 'InCsumErrors', 'MemErrors']) {
    const index = names.indexOf(name);
    if (index < 0 || !/^\d+$/.test(values[index])) throw new Error(`Missing numeric UDP counter: ${name}`);
    counters[name] = Number(values[index]);
  }
  return counters;
}

export async function readLinuxUdpCounters() {
  if (process.platform !== 'linux') return null;
  return parseUdpCounters(await readFile('/proc/net/snmp', 'utf8'));
}

export function deltaUdpCounters(before, after) {
  if (!before || !after) return null;
  return Object.fromEntries(Object.keys(before).map(name => [name, after[name] - before[name]]));
}
