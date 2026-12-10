import { expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { cpus, totalmem, release } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { io, type Socket } from 'socket.io-client';
import type { MeetingSnapshotView } from '@peer-pulse/contracts';
import { EvaluationFixture } from './evaluation-fixture.js';
import { LoginSessionService } from '../apps/api/src/login-session.service.js';
import { PresenceService } from '../apps/api/src/presence.service.js';
import { RealtimeBus } from '../apps/api/src/realtime-bus.js';
import { OutboxWorker } from '../apps/api/src/outbox.worker.js';

function bounded(name: string, fallback: number, minimum: number, maximum: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  return value;
}

it('measures authenticated live control traffic across two API instances', async () => {
  const attendees = bounded('CONTROL_ATTENDEES', 500, 2, 500);
  const seconds = bounded('CONTROL_SECONDS', 30, 5, 120);
  const rampPerSecond = bounded('CONTROL_RAMP', 10, 1, 20);
  // Keep the full bounded run inside the explicit five-minute harness deadline.
  if (attendees / rampPerSecond + seconds > 220) throw new Error('Ramp plus steady measurement must fit within 220 seconds');
  const directory = resolve('.local/capacity', `control-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const fixture = new EvaluationFixture(inject('databaseUrl'));
  const peerIds = Array.from({ length: attendees }, () => randomUUID());
  const sockets: Socket[] = [];
  const expectedDisconnects = new Set<Socket>();
  const failures: Record<string, number> = {};
  const timings: number[] = [];
  const joinTimings: number[] = [];
  const resources: { cpuPercent: number; rssBytes: number }[] = [];
  const startedAt = new Date().toISOString();
  const report: Record<string, unknown> = {
    version: 1, startedAt, attendees, seconds, rampPerSecond,
    scope: 'Two API instances and Node Socket.IO generator in one process; real PostgreSQL and Redis; fixture-issued cookies and CSRF. Excludes OIDC, browser rendering, TLS, media and independent-pod CPU.',
    host: { platform: process.platform, release: release(), cpuModel: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem(), node: process.version },
    criteria: { unexpectedErrors: 0, steadySyncP95Ms: 1000, allConnectionsPresent: true, revokedLoginsDisconnected: true },
    passed: false,
  };
  const failure = (code: string) => { failures[code] = (failures[code] ?? 0) + 1; };
  const latency = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return { samples: sorted.length, p50Ms: sorted[Math.floor((sorted.length - 1) * .5)] ?? null, p95Ms: sorted[Math.floor((sorted.length - 1) * .95)] ?? null, maxMs: sorted.at(-1) ?? null };
  };
  let lastCpu = process.cpuUsage();
  let lastSample = performance.now();
  const sampler = setInterval(() => {
    const now = performance.now();
    const current = process.cpuUsage();
    resources.push({ cpuPercent: (current.user + current.system - lastCpu.user - lastCpu.system) / ((now - lastSample) * 10), rssBytes: process.memoryUsage().rss });
    lastCpu = current;
    lastSample = now;
  }, 1000);
  const sessions = () => fixture.apps[0]!.get(LoginSessionService);
  type Credentials = Awaited<ReturnType<LoginSessionService['create']>> & { cookie: string };
  const credentials: Credentials[] = [];
  const open = async (login: Credentials, index: number, sessionId: string) => {
    const socket = io(fixture.urls[index % 2]!, { path: '/live/socket.io', transports: ['websocket'], reconnection: false, autoConnect: false, timeout: 5000, extraHeaders: { origin: 'http://localhost:5173', cookie: login.cookie }, auth: { tenantId: fixture.tenantId, sessionId, csrfToken: login.csrfToken } });
    sockets.push(socket);
    socket.on('disconnect', () => { if (!expectedDisconnects.has(socket)) failure('UNEXPECTED_DISCONNECT'); });
    const start = performance.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('JOIN_TIMEOUT')), 10_000);
      const snapshot = () => finish();
      const rejected = (error: Error & { data?: { code?: string } }) => finish(new Error(error.data?.code === 'SESSION_FULL' ? 'SESSION_FULL' : 'JOIN_REJECTED'));
      function finish(error?: Error) {
        clearTimeout(timer);
        socket.off('session.snapshot', snapshot);
        socket.off('connect_error', rejected);
        if (error) reject(error); else resolve();
      }
      socket.once('session.snapshot', snapshot);
      socket.once('connect_error', rejected);
      socket.connect();
    });
    joinTimings.push(performance.now() - start);
    return socket;
  };
  try {
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
    vi.stubEnv('REDIS_URL', inject('redisUrl'));
    vi.stubEnv('REALTIME_ENABLED', 'true');
    await fixture.start();
    for (const app of fixture.apps) await vi.waitFor(() => expect(app.get(RealtimeBus).ready).toBe(true));
    await fixture.owner.query("INSERT INTO pulse.identities(id,issuer,subject,display_name) SELECT id,'https://evaluation.test',id::text,'Capacity peer' FROM unnest($1::uuid[]) AS id", [peerIds]);
    await fixture.owner.query("INSERT INTO pulse.memberships(tenant_id,user_id,role) SELECT $1,id,'peer' FROM unnest($2::uuid[]) AS id", [fixture.tenantId, peerIds]);
    await fixture.owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) SELECT $1,$2,id FROM unnest($3::uuid[]) AS id', [fixture.tenantId, fixture.classId, peerIds]);
    const response = await fixture.request(`projects/${fixture.projectId}/sessions`, 'teacher', { id: randomUUID(), title: 'Control-plane capacity' });
    expect(response.status).toBe(201);
    let meeting: MeetingSnapshotView = await response.json();
    meeting = await fixture.command(await fixture.command(meeting, 'open_lobby'), 'start_live');
    const userIds = [fixture.users.teacher, ...peerIds];
    for (const userId of userIds) {
      const login = await sessions().create({ tenantId: fixture.tenantId, userId, role: userId === fixture.users.teacher ? 'teacher' : 'peer', displayName: 'Capacity attendee' });
      credentials.push({ ...login, cookie: `${sessions().cookieName(fixture.tenantId)}=${login.token}` });
    }
    const rampStarted = performance.now();
    for (let offset = 0; offset < attendees; offset += rampPerSecond) {
      const due = rampStarted + Math.floor(offset / rampPerSecond) * 1000;
      await delay(Math.max(0, due - performance.now()));
      await Promise.all(credentials.slice(offset, Math.min(attendees, offset + rampPerSecond)).map((login, index) => open(login, offset + index, meeting.id)));
    }
    report.rampSeconds = (performance.now() - rampStarted) / 1000;
    const presence = fixture.apps[0]!.get(PresenceService);
    report.presence = await presence.update(fixture.tenantId, meeting.id, 'count');
    expect(report.presence).toEqual({ connections: attendees, participants: attendees });
    if (attendees === 500) {
      await expect(open(credentials[attendees]!, attendees, meeting.id)).rejects.toThrow('SESSION_FULL');
      report.overflowRejected = true;
    }
    const steadyStarted = performance.now();
    // Start each client's sync at a distinct phase, then refresh every five seconds.
    await Promise.all(sockets.slice(0, attendees).map(async (socket, index) => {
      await delay(index / attendees * 5000);
      while (performance.now() - steadyStarted < seconds * 1000) {
        const start = performance.now();
        try {
          const result = await socket.timeout(3000).emitWithAck('session.sync', { knownRevision: meeting.revision });
          if (!result.ok || result.data.snapshot.id !== meeting.id || result.data.snapshot.revision !== meeting.revision) failure('INVALID_SYNC');
          else timings.push(performance.now() - start);
        } catch { failure('SYNC_TIMEOUT'); }
        await delay(Math.max(0, 5000 - (performance.now() - start)));
      }
    }));
    report.steadySeconds = (performance.now() - steadyStarted) / 1000;
    expect(await presence.update(fixture.tenantId, meeting.id, 'count')).toEqual({ connections: attendees, participants: attendees });
    const revokeCount = Math.min(10, attendees - 1);
    const revoked = sockets.slice(1, revokeCount + 1);
    revoked.forEach(socket => expectedDisconnects.add(socket));
    for (let index = 1; index <= revokeCount; index++) {
      const login = credentials[index]!;
      const response = await fetch(`${fixture.urls[0]}/api/tenants/${fixture.tenantId}/auth/session`, { method: 'DELETE', headers: { cookie: login.cookie, origin: 'http://localhost:5173', 'x-csrf-token': login.csrfToken }, signal: AbortSignal.timeout(5000) });
      expect(response.status).toBe(204);
    }
    await fixture.apps[0]!.get(OutboxWorker).runTenant(fixture.tenantId);
    await vi.waitFor(async () => {
      expect(revoked.every(socket => !socket.connected)).toBe(true);
      expect((await presence.update(fixture.tenantId, meeting.id, 'count')).connections).toBe(attendees - revokeCount);
    }, { timeout: 10_000 });
    report.revokedConnections = revokeCount;
    expect(Object.keys(failures)).toHaveLength(0);
    expect(timings.length).toBeGreaterThanOrEqual(attendees);
    expect(latency(timings).p95Ms!).toBeLessThanOrEqual(1000);
    report.passed = true;
  } finally {
    clearInterval(sampler);
    report.finishedAt = new Date().toISOString();
    report.join = latency(joinTimings);
    report.sync = latency(timings);
    report.failures = failures;
    report.combinedProcess = { samples: resources.length, peakCpuPercent: Math.max(0, ...resources.map(value => value.cpuPercent)), peakRssBytes: Math.max(0, ...resources.map(value => value.rssBytes)) };
    await writeFile(resolve(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    console.log(`Control-plane measurement: ${JSON.stringify({ passed: report.passed, attendees, sync: report.sync, failures, report: resolve(directory, 'report.json') })}`);
    sockets.forEach(socket => { expectedDisconnects.add(socket); socket.disconnect(); });
    try { await fixture.close(); }
    finally {
      const cleanup = new Pool({ connectionString: inject('databaseUrl') });
      try { await cleanup.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [peerIds]); }
      finally { await cleanup.end(); vi.unstubAllEnvs(); }
    }
  }
});
