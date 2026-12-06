import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { EvaluationFixture } from '../../../tests/evaluation-fixture.js';

let fixture: EvaluationFixture;
beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', inject('databaseUrl'));
  fixture = new EvaluationFixture(inject('databaseUrl'));
  await fixture.start();
});
afterAll(async () => { await fixture?.close(); vi.unstubAllEnvs(); });

it('persists private answers and returns the same receipt on retries after completion', async () => {
  const { path, snapshot, roundId } = await fixture.round();
  expect(await (await fixture.request(path)).json()).toEqual({ submission: null });
  const input = fixture.input();
  const response = await fixture.request(path, 'peer', input);
  expect(response.status).toBe(201);
  const receipt = await response.json();
  expect(receipt).toMatchObject({ id: input.id, roundId, rubricVersionId: snapshot.rounds[0]!.rubricVersionId, answers: input.answers });
  const persisted = await fixture.owner.query('SELECT answers FROM pulse.evaluation_submissions WHERE tenant_id=$1 AND id=$2', [fixture.tenantId, input.id]);
  expect(persisted.rows[0].answers).toEqual(input.answers);
  expect(await (await fixture.request(path)).json()).toEqual({ submission: receipt });
  expect(await (await fixture.request(path, 'second')).json()).toEqual({ submission: null });
  await fixture.command(snapshot, 'complete', true);
  const retry = await fixture.request(path, 'peer', { id: randomUUID(), answers: [...input.answers].reverse() }, 1);
  expect(retry.status).toBe(201);
  expect(await retry.json()).toEqual(receipt);
  expect((await fixture.request(path, 'peer', fixture.input(2))).status).toBe(409);
  const audit = await fixture.owner.query("SELECT details FROM pulse.audit_events WHERE tenant_id=$1 AND subject_id=$2 AND event='evaluation.submitted'", [fixture.tenantId, input.id]);
  expect(audit.rows).toHaveLength(1);
  expect(JSON.stringify(audit.rows)).not.toContain('Clear presentation');
});

it('accepts one distinct answer across two API instances and deduplicates concurrent identical answers', async () => {
  let { path, roundId } = await fixture.round();
  const responses = await Promise.all([0, 1].map(server => fixture.request(path, 'peer', fixture.input(server + 1), server)));
  expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  expect((await fixture.owner.query('SELECT id FROM pulse.evaluation_submissions WHERE tenant_id=$1 AND round_id=$2', [fixture.tenantId, roundId])).rows).toHaveLength(1);
  ({ path } = await fixture.round());
  const same = fixture.input();
  const repeated = await Promise.all([0, 1].map(server => fixture.request(path, 'peer', same, server)));
  expect(repeated.map(response => response.status)).toEqual([201, 201]);
  expect(await repeated[0]!.json()).toEqual(await repeated[1]!.json());
});

it('rejects identifier reuse across concurrent meetings without a server error', async () => {
  const rounds = await Promise.all([fixture.round(), fixture.round()]);
  const input = fixture.input();
  const results = await Promise.all(rounds.map(({ path }, server) => fixture.request(path, 'peer', input, server)));
  expect(results.map(response => response.status).sort()).toEqual([201, 409]);
  expect((await results.find(response => response.status === 409)!.json()).error.code).toBe('CREATE_CONFLICT');
});

it('denies staff, unenrolled users, unrelated sessions and cross-tenant access', async () => {
  const { path, snapshot, roundId } = await fixture.round();
  for (const user of ['admin', 'lab', 'teacher', 'unassigned'] as const) {
    expect((await fixture.request(path, user, fixture.input())).status).toBe(403);
    expect((await fixture.request(path, user)).status).toBe(403);
  }
  expect((await fixture.request(path, 'outsider', fixture.input())).status).toBe(404);
  expect((await fixture.request(path, 'peer', fixture.input(), 0, fixture.otherTenantId)).status).toBe(404);
  const other = await fixture.round();
  expect((await fixture.request(`sessions/${other.snapshot.id}/rounds/${roundId}/evaluation`, 'peer', fixture.input())).status).toBe(404);
  expect((await fixture.request(`sessions/${snapshot.id}/rounds/${randomUUID()}/evaluation`, 'peer', fixture.input())).status).toBe(404);
});

it('uses frozen eligibility despite later team changes and denies departed or late-enrolled peers', async () => {
  const { path } = await fixture.round();
  await fixture.owner.query('DELETE FROM pulse.team_members WHERE tenant_id=$1 AND project_id=$2 AND user_id=$3', [fixture.tenantId, fixture.projectId, fixture.users.presenter]);
  await fixture.owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [fixture.tenantId, fixture.classId, fixture.users.late]);
  await fixture.owner.query('DELETE FROM pulse.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3', [fixture.tenantId, fixture.classId, fixture.users.second]);
  try {
    expect((await fixture.request(path, 'presenter', fixture.input())).status).toBe(403);
    expect((await fixture.request(path, 'late', fixture.input())).status).toBe(403);
    expect((await fixture.request(path, 'second', fixture.input())).status).toBe(404);
    expect((await fixture.request(path, 'peer', fixture.input())).status).toBe(201);
  } finally {
    await fixture.owner.query('INSERT INTO pulse.team_members(tenant_id,project_id,class_id,team_id,user_id) VALUES($1,$2,$3,$4,$5)', [fixture.tenantId, fixture.projectId, fixture.classId, fixture.teamId, fixture.users.presenter]);
    await fixture.owner.query('DELETE FROM pulse.class_enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3', [fixture.tenantId, fixture.classId, fixture.users.late]);
    await fixture.owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [fixture.tenantId, fixture.classId, fixture.users.second]);
  }
});

it('enforces database deadlines even before a background timer advances the round', async () => {
  const { path, snapshot, roundId } = await fixture.round();
  const client = await fixture.owner.connect();
  let pending: Promise<Response>;
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM pulse.meeting_sessions WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [fixture.tenantId, snapshot.id]);
    pending = fixture.request(path, 'peer', fixture.input(), 1);
    await client.query("UPDATE pulse.presentation_rounds SET evaluation_deadline=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND id=$2", [fixture.tenantId, roundId]);
    await client.query('COMMIT');
  } finally { await client.query('ROLLBACK'); client.release(); }
  const response = await pending!;
  expect(response.status).toBe(409);
  expect((await response.json()).error.code).toBe('EVALUATION_CLOSED');
  expect((await fixture.owner.query('SELECT id FROM pulse.evaluation_submissions WHERE tenant_id=$1 AND round_id=$2', [fixture.tenantId, roundId])).rows).toHaveLength(0);
});

it('rejects submission before evaluation opens and after the meeting closes', async () => {
  const { path, snapshot } = await fixture.round(false);
  expect((await fixture.request(path, 'peer', fixture.input())).status).toBe(409);
  await fixture.command(snapshot, 'close');
  expect((await fixture.request(path, 'peer', fixture.input())).status).toBe(409);
});

it('validates required fields, integer bounds, duplicate and unknown criteria, and text length', async () => {
  const { path } = await fixture.round();
  const valid = fixture.input();
  const malformed = [[], [valid.answers[1]], [valid.answers[0], valid.answers[0]], [{ criterionId: randomUUID(), value: 4 }], ...[0, 6, 1.5, '4'].map(value => [{ criterionId: fixture.ratingId, value }]), [valid.answers[0], { criterionId: fixture.textId, value: 'x'.repeat(81) }]];
  for (const answers of malformed) expect((await fixture.request(path, 'peer', { id: randomUUID(), answers })).status).toBe(400);
  expect((await fixture.request(path, 'peer', { ...valid, userId: fixture.users.second })).status).toBe(400);
  expect((await fixture.request(path, 'peer', { id: randomUUID(), answers: [valid.answers[0]] })).status).toBe(201);
});

it('validates frozen criteria after a new publication and treats optional empty text as omitted', async () => {
  const { path } = await fixture.round();
  await fixture.publish({ ...fixture.definition, criteria: [{ ...fixture.definition.criteria[0], max: 10 }, fixture.definition.criteria[1]] });
  try {
    expect((await fixture.request(path, 'peer', fixture.input(9))).status).toBe(400);
    const input = fixture.input(5, '');
    const first = await fixture.request(path, 'peer', input);
    expect(first.status).toBe(201);
    const receipt = await first.json();
    expect(receipt.answers).toEqual([input.answers[0]]);
    expect(await (await fixture.request(path, 'peer', { id: randomUUID(), answers: [input.answers[0]] })).json()).toEqual(receipt);
  } finally { await fixture.publish(fixture.definition); }
});

it('requires meaningful text when the frozen rubric marks it required', async () => {
  await fixture.publish({ ...fixture.definition, criteria: [fixture.definition.criteria[0], { ...fixture.definition.criteria[1], required: true }] });
  try {
    const { path } = await fixture.round();
    expect((await fixture.request(path, 'peer', fixture.input(4, '   '))).status).toBe(400);
    expect((await fixture.request(path, 'peer', fixture.input(4, 'Constructive feedback'))).status).toBe(201);
  } finally { await fixture.publish(fixture.definition); }
});

it('rolls back answers on audit failure and safely retries after recovery', async () => {
  const { path } = await fixture.round();
  const input = fixture.input();
  await fixture.owner.query(`CREATE FUNCTION pulse.reject_evaluation_audit_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.subject_id='${input.id}'::uuid AND NEW.event='evaluation.submitted' THEN RAISE EXCEPTION 'deliberate audit failure'; END IF; RETURN NEW; END $$`);
  await fixture.owner.query('CREATE TRIGGER reject_evaluation_audit_fixture BEFORE INSERT ON pulse.audit_events FOR EACH ROW EXECUTE FUNCTION pulse.reject_evaluation_audit_fixture()');
  try {
    expect((await fixture.request(path, 'peer', input)).status).toBe(500);
    expect((await fixture.owner.query('SELECT id FROM pulse.evaluation_submissions WHERE tenant_id=$1 AND id=$2', [fixture.tenantId, input.id])).rows).toHaveLength(0);
  } finally {
    await fixture.owner.query('DROP TRIGGER reject_evaluation_audit_fixture ON pulse.audit_events');
    await fixture.owner.query('DROP FUNCTION pulse.reject_evaluation_audit_fixture()');
  }
  expect((await fixture.request(path, 'peer', input)).status).toBe(201);
});

it('enforces submission immutability and cross-tenant privacy in PostgreSQL', async () => {
  const { path, roundId } = await fixture.round();
  const input = fixture.input();
  expect((await fixture.request(path, 'peer', input)).status).toBe(201);
  const changed = await fixture.publish(fixture.definition);
  await expect(fixture.owner.query("INSERT INTO pulse.evaluation_submissions(tenant_id,id,round_id,user_id,rubric_version_id,answers,answer_hash) VALUES($1,$2,$3,$4,$5,'[]',$6)", [fixture.tenantId, randomUUID(), roundId, fixture.users.second, changed.id, '0'.repeat(64)])).rejects.toThrow('foreign key constraint');
  const client = await fixture.owner.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE peerpulse_app');
    await client.query("SELECT set_config('pulse.tenant_id',$1,true)", [fixture.otherTenantId]);
    expect((await client.query('SELECT id FROM pulse.evaluation_submissions WHERE id=$1', [input.id])).rows).toHaveLength(0);
    await expect(client.query('UPDATE pulse.evaluation_submissions SET answers=answers WHERE id=$1', [input.id])).rejects.toThrow('permission denied');
  } finally { await client.query('ROLLBACK'); client.release(); }
});
