import { readFile, readdir, readlink } from 'node:fs/promises';

/** Keep only inode, queue size and drop count; addresses and ports stay private. */
export function parseUdpSocketTable(table) {
  const sockets = new Map();
  for (const line of table.trim().split('\n').slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 13) continue;
    const queues = columns[4].split(':');
    const inode = columns[9];
    const drops = columns.at(-1);
    if (queues.length !== 2 || !queues.every(value => /^[0-9a-fA-F]+$/.test(value)) || !/^\d+$/.test(inode) || !/^\d+$/.test(drops)) continue;
    sockets.set(inode, { rxQueueBytes: Number.parseInt(queues[1], 16), drops: Number(drops) });
  }
  return sockets;
}

export async function readProcessUdpQueues(pid) {
  const descriptors = await readdir(`/proc/${pid}/fd`);
  const links = await Promise.all(descriptors.map(async descriptor => {
    try { return await readlink(`/proc/${pid}/fd/${descriptor}`); } catch { return null; }
  }));
  const inodes = new Set(links.map(link => /^socket:\[(\d+)\]$/.exec(link ?? '')?.[1]).filter(Boolean));
  const [ipv4, ipv6] = await Promise.all([readFile(`/proc/${pid}/net/udp`, 'utf8'), readFile(`/proc/${pid}/net/udp6`, 'utf8')]);
  const sockets = new Map([...parseUdpSocketTable(ipv4), ...parseUdpSocketTable(ipv6)]);
  const result = { sockets: 0, queuedSockets: 0, rxQueueBytes: 0, peakRxQueueBytes: 0, socketDrops: 0 };
  for (const inode of inodes) {
    const socket = sockets.get(inode);
    if (!socket) continue;
    result.sockets++;
    result.queuedSockets += Number(socket.rxQueueBytes > 0);
    result.rxQueueBytes += socket.rxQueueBytes;
    result.peakRxQueueBytes = Math.max(result.peakRxQueueBytes, socket.rxQueueBytes);
    result.socketDrops += socket.drops;
  }
  return result;
}
