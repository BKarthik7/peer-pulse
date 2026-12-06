import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { MeetingSnapshotView } from '@peer-pulse/contracts';
import { EvaluationFixture } from '../../../tests/evaluation-fixture.js';
import { ResultsRepository } from './results.repository.js';
import { DatabaseService } from './database.js';
import { sql } from 'drizzle-orm';

let fixture: EvaluationFixture;
beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  fixture = new EvaluationFixture(inject('databaseUrl'));
  await fixture.start();
});
afterAll(async () => { await fixture?.close(); vi.unstubAllEnvs(); });
const resultsPath = (snapshot: MeetingSnapshotView, roundId: string) => `sessions/${snapshot.id}/rounds/${roundId}/results`;

it('reports no score for an unanswered round and exports its frozen headers', async () => {
  const { snapshot, roundId } = await fixture.round();
  const path = resultsPath(snapshot, roundId);
  const response = await fixture.request(path, 'teacher');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const result = await response.json();
  expect(result).toMatchObject({ counts: { eligible: 2, submitted: 0, pending: 2 }, averageScorePercent: null, responses: [], nextCursor: null });
  expect(result.criteria.every((criterion: { answered: number; average: null }) => criterion.answered === 0 && criterion.average === null)).toBe(true);
  const csv = await fixture.request(`${path}.csv`, 'teacher');
  expect(csv.status).toBe(200);
  expect((await csv.text()).trim().split('\r\n')).toHaveLength(1);
});

it('calculates weighted normalized scores and criterion averages from persisted answers', async () => {
  const delivery = { id: randomUUID(), type: 'rating', label: 'Delivery', required: false, min: 0, max: 10, weight: 1 };
  await fixture.publish({ ...fixture.definition, criteria: [...fixture.definition.criteria, delivery] });
  try {
    const { path, snapshot, roundId } = await fixture.round();
    const first = fixture.input(5);
    const firstBody = { ...first, answers: [...first.answers, { criterionId: delivery.id, value: 0 }] };
    expect((await fixture.request(path, 'peer', firstBody)).status).toBe(201);
    expect((await fixture.request(path, 'second', fixture.input(1), 1)).status).toBe(201);
    await fixture.publish({ ...fixture.definition, title: 'Future rubric' });
    const response = await fixture.request(resultsPath(snapshot, roundId), 'teacher', undefined, 1);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ counts: { eligible: 2, submitted: 2, pending: 0 }, averageScorePercent: 33.3333 });
    expect(result.responses.find((row: { userId: string }) => row.userId === fixture.users.peer)).toMatchObject({ scorePercent: 66.6667, answers: firstBody.answers });
    expect(result.responses.find((row: { userId: string }) => row.userId === fixture.users.second).scorePercent).toBe(0);
    expect(result.criteria.find((criterion: { id: string }) => criterion.id === fixture.ratingId)).toMatchObject({ average: 3, answered: 2 });
    expect(result.criteria.find((criterion: { id: string }) => criterion.id === delivery.id)).toMatchObject({ average: 0, answered: 1 });
    expect(result.rubric.definition.title).toBe(fixture.definition.title);
  } finally { await fixture.publish(fixture.definition); }
});

it('paginates responses without changing complete aggregates and validates cursors', async () => {
  const { snapshot, roundId, path } = await fixture.round();
  for (const user of ['peer', 'second'] as const) expect((await fixture.request(path, user, fixture.input())).status).toBe(201);
  const url = resultsPath(snapshot, roundId);
  const first = await (await fixture.request(`${url}?limit=1`, 'teacher')).json();
  expect(first.responses).toHaveLength(1);
  expect(first.nextCursor).toBe(first.responses[0].id);
  expect(first.counts.submitted).toBe(2);
  const second = await (await fixture.request(`${url}?limit=1&after=${first.nextCursor}`, 'teacher', undefined, 1)).json();
  expect(second.responses).toHaveLength(1);
  expect(second.responses[0].id).not.toBe(first.responses[0].id);
  expect(second.nextCursor).toBe(null);
  expect(second.averageScorePercent).toBe(first.averageScorePercent);
  for (const query of ['limit=0', 'limit=101', 'limit=1.5', 'limit=no', 'after=invalid', 'userId=someone']) expect((await fixture.request(`${url}?${query}`, 'teacher')).status).toBe(400);
});

it('limits results and downloads to authorized staff in the assigned class and tenant', async () => {
  const { snapshot, roundId } = await fixture.round();
  const path = resultsPath(snapshot, roundId);
  for (const suffix of ['', '.csv']) {
    for (const user of ['peer', 'presenter', 'outsider'] as const) expect((await fixture.request(path + suffix, user)).status).toBe(403);
    expect((await fixture.request(path + suffix, 'unassigned')).status).toBe(404);
    for (const user of ['admin', 'lab', 'teacher'] as const) expect((await fixture.request(path + suffix, user)).status).toBe(200);
    expect((await fixture.request(path + suffix, 'teacher', undefined, 0, fixture.otherTenantId)).status).toBe(404);
  }
  const other = await fixture.round();
  expect((await fixture.request(`sessions/${other.snapshot.id}/rounds/${roundId}/results`, 'teacher')).status).toBe(404);
  await fixture.owner.query('DELETE FROM pulse.class_teachers WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3', [fixture.tenantId, fixture.classId, fixture.users.teacher]);
  try { expect((await fixture.request(path, 'teacher')).status).toBe(404); }
  finally { await fixture.owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [fixture.tenantId, fixture.classId, fixture.users.teacher]); }
});

it('quotes multiline responses and neutralizes formulas in names, labels and comments', async () => {
  await fixture.publish({ ...fixture.definition, criteria: [fixture.definition.criteria[0], { ...fixture.definition.criteria[1], label: '=SUM(1,2)' }] });
  await fixture.owner.query('UPDATE pulse.identities SET display_name=$1 WHERE id=$2', [' \t+HYPERLINK("x")', fixture.users.peer]);
  try {
    const { snapshot, roundId, path } = await fixture.round();
    const comment = '\n@SUM(1,2)\n"quoted", line';
    const input = fixture.input(4, comment);
    expect((await fixture.request(path, 'peer', input)).status).toBe(201);
    const response = await fixture.request(`${resultsPath(snapshot, roundId)}.csv`, 'teacher');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="evaluation-${roundId}.csv"`);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const csv = await response.text();
    expect(csv).toContain(`"'=SUM(1,2) (${fixture.textId})"`);
    expect(csv).toContain('"\' \t+HYPERLINK(""x"")"');
    expect(csv).toContain('"\'\n@SUM(1,2)\n""quoted"", line"');
    expect(csv).toContain(`"${input.id}"`);
    const result = await (await fixture.request(resultsPath(snapshot, roundId), 'teacher')).json();
    expect(result.responses[0].answers[1].value).toBe(comment);
  } finally {
    await fixture.publish(fixture.definition);
    await fixture.owner.query("UPDATE pulse.identities SET display_name='peer' WHERE id=$1", [fixture.users.peer]);
  }
});

it('holds one report snapshot while another API accepts a later response', async () => {
  const { snapshot, roundId, path } = await fixture.round();
  const first = fixture.input(5, 'before-export');
  const second = fixture.input(1, 'after-export-start');
  expect((await fixture.request(path, 'peer', first)).status).toBe(201);
  const chunks: string[] = [];
  await fixture.apps[0]!.get(ResultsRepository).export({ tenantId: fixture.tenantId, userId: fixture.users.teacher, role: 'teacher', displayName: 'teacher' }, snapshot.id, roundId, async chunk => {
    chunks.push(chunk);
    if (chunks.length === 1) expect((await fixture.request(path, 'second', second, 1)).status).toBe(201);
  });
  expect(chunks.join('')).toContain(first.id);
  expect(chunks.join('')).not.toContain(second.id);
  expect((await (await fixture.request(resultsPath(snapshot, roundId), 'teacher')).json()).counts.submitted).toBe(2);
});

it('keeps identical session and round IDs isolated between institutions', async () => {
  const { snapshot, roundId, path } = await fixture.round();
  expect((await fixture.request(path, 'peer', fixture.input(5))).status).toBe(201);
  const tid = fixture.otherTenantId;
  const send = async (endpoint: string, body: unknown) => {
    const response = await fixture.request(endpoint, 'teacher', body, 1, tid);
    expect(response.status).toBe(201);
    return response.json();
  };
  await send(`projects/${fixture.projectId}/rubrics`, { id: randomUUID(), expectedVersion: 0, definition: fixture.definition });
  await send(`projects/${fixture.projectId}/teams`, { id: fixture.teamId, name: 'Other presenters', memberIds: [fixture.users.presenter] });
  let foreign: MeetingSnapshotView = await send(`projects/${fixture.projectId}/sessions`, { id: snapshot.id, title: 'Other institution' });
  foreign = await send(`sessions/${foreign.id}/rounds`, { id: roundId, teamId: fixture.teamId, expectedRevision: foreign.revision, presentationSeconds: 30, evaluationSeconds: 30 });
  for (const action of ['open_lobby', 'start_live', 'start', 'open_evaluation']) foreign = await send(`sessions/${foreign.id}/${['start', 'open_evaluation'].includes(action) ? `rounds/${roundId}/` : ''}commands`, { action, expectedRevision: foreign.revision });
  const input = fixture.input(1);
  expect((await fixture.request(path, 'peer', input, 1, tid)).status).toBe(201);
  const result = await (await fixture.request(resultsPath(snapshot, roundId), 'teacher')).json();
  const other = await (await fixture.request(resultsPath(snapshot, roundId), 'teacher', undefined, 1, tid)).json();
  expect(result.counts.submitted).toBe(1);
  expect(other.counts.submitted).toBe(1);
  expect(result.averageScorePercent).toBe(100);
  expect(other.averageScorePercent).toBe(0);
  expect((await (await fixture.request(`${resultsPath(snapshot, roundId)}.csv`, 'teacher')).text())).not.toContain(input.id);
});

it('rejects writes in report snapshots and releases a failed exporter connection', async () => {
  const database = fixture.apps[0]!.get(DatabaseService);
  await expect(database.snapshot(fixture.tenantId, db => db.execute(sql`UPDATE pulse.tenants SET name=name WHERE id=${fixture.tenantId}::uuid`))).rejects.toMatchObject({ cause: { code: '25006' } });
  const { snapshot, roundId } = await fixture.round();
  // Exceed the pool's ten clients so a leaked transaction would exhaust it.
  for (let index = 0; index < 12; index++) await expect(fixture.apps[0]!.get(ResultsRepository).export({ tenantId: fixture.tenantId, userId: fixture.users.teacher, role: 'teacher', displayName: 'teacher' }, snapshot.id, roundId, async () => { throw new Error('reader disconnected'); })).rejects.toThrow('reader disconnected');
  expect((await fixture.request(resultsPath(snapshot, roundId), 'teacher')).status).toBe(200);
});
