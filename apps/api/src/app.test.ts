import 'reflect-metadata';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from './app.module.js';

let app: INestApplication;
let baseUrl: string;

beforeAll(async () => {
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
});

it('serves API health through the HTTP entry point', async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok', service: 'peer-pulse-api' });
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

it('generates different operation identifiers for concurrent requests', async () => {
  const responses = await Promise.all(Array.from({ length: 4 }, () => fetch(`${baseUrl}/api/health`)));
  expect(new Set(responses.map(response => response.headers.get('x-request-id'))).size).toBe(4);
});
