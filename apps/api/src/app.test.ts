import 'reflect-metadata';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { createApplication } from './application.js';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MigrationRunner } from './migrate.js';

let app: INestApplication;
let baseUrl: string;

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  app = await createApplication(true);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
});

it('serves API health through the HTTP entry point', async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok', service: 'peer-pulse-api' });
});

it('serves readiness only when its application database accepts queries', async () => {
  const response = await fetch(`${baseUrl}/api/ready`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ready', service: 'peer-pulse-api' });
  vi.stubEnv('DATABASE_URL', 'postgresql://unavailable:never-expose-password@127.0.0.1:1/unavailable');
  const unavailable = await createApplication(true);
  try {
    await unavailable.listen(0, '127.0.0.1');
    const url = await unavailable.getUrl();
    expect((await fetch(`${url}/api/health`)).status).toBe(200);
    const failed = await fetch(`${url}/api/ready`);
    expect(failed.status).toBe(503);
    const body = await failed.json();
    expect(body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(body.error.errorId).toMatch(/^[a-f0-9-]{36}$/);
    expect(JSON.stringify(body)).not.toContain('never-expose-password');
  } finally { await unavailable.close(); vi.stubEnv('DATABASE_URL', inject('databaseUrl')); }
});

it('propagates trace IDs and returns a safe correlated error envelope', async () => {
  const traceId = 'a'.repeat(32);
  const response = await fetch(`${baseUrl}/api/missing?token=never-log-this`, {
    headers: { traceparent: `00-${traceId}-${'b'.repeat(16)}-01` },
  });
  expect(response.status).toBe(404);
  expect(response.headers.get('x-trace-id')).toBe(traceId);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = await response.json();
  expect(body.error).toMatchObject({ code: 'NOT_FOUND', traceId });
  expect(body.error.errorId).toMatch(/^[a-f0-9-]{36}$/);
  expect(JSON.stringify(body)).not.toContain('never-log-this');
});

it('keeps an upgraded API unready until its required migration commits, without losing liveness', async () => {
  const owner = new Pool({ connectionString: inject('databaseUrl') });
  const name = `readiness_${randomUUID().replaceAll('-', '')}`;
  const directory = await mkdtemp(join(tmpdir(), 'peer-pulse-prior-schema-'));
  let upgraded: INestApplication | undefined;
  let database: Pool | undefined;
  let created = false;
  try {
    await owner.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(inject('databaseUrl'));
    url.pathname = `/${name}`;
    database = new Pool({ connectionString: url.href });
    const migrations = new URL('../db/migrations/', import.meta.url);
    const files = (await readdir(migrations)).filter(name => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
    for (const file of files.slice(0, -1)) await copyFile(new URL(file, migrations), join(directory, file));
    await new MigrationRunner(database, directory).run();
    vi.stubEnv('DATABASE_URL', url.href);
    upgraded = await createApplication(true);
    await upgraded.listen(0, '127.0.0.1');
    const origin = await upgraded.getUrl();
    expect((await fetch(`${origin}/api/health`)).status).toBe(200);
    expect((await fetch(`${origin}/api/ready`)).status).toBe(503);
    await new MigrationRunner(database).run();
    expect((await fetch(`${origin}/api/ready`)).status).toBe(200);
  } finally {
    await upgraded?.close();
    await database?.end();
    if (created) await owner.query(`DROP DATABASE "${name}"`);
    await owner.end();
    await rm(directory, { recursive: true, force: true });
    vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  }
});

it('generates different operation identifiers for concurrent requests', async () => {
  const responses = await Promise.all(Array.from({ length: 4 }, () => fetch(`${baseUrl}/api/health`)));
  expect(new Set(responses.map(response => response.headers.get('x-request-id'))).size).toBe(4);
});
