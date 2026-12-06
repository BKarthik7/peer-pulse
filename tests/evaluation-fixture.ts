import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { INestApplication } from '@nestjs/common';
import type { MeetingSnapshotView, TenantRole } from '@peer-pulse/contracts';
import { createApplication } from '../apps/api/src/application.js';
import { LoginSessionService } from '../apps/api/src/login-session.service.js';

export class EvaluationFixture {
  readonly tenantId = randomUUID();
  readonly otherTenantId = randomUUID();
  readonly classId = randomUUID();
  readonly projectId = randomUUID();
  readonly teamId = randomUUID();
  readonly users = { admin: randomUUID(), lab: randomUUID(), teacher: randomUUID(), unassigned: randomUUID(), presenter: randomUUID(), peer: randomUUID(), second: randomUUID(), late: randomUUID(), outsider: randomUUID() };
  readonly ratingId = randomUUID();
  readonly textId = randomUUID();
  readonly definition = { title: 'Presentation', criteria: [{ id: this.ratingId, type: 'rating' as const, label: 'Clarity', required: true, min: 1, max: 5, weight: 2 }, { id: this.textId, type: 'text' as const, label: 'Feedback', required: false, maxLength: 80 }] };
  readonly apps: INestApplication[] = [];
  readonly urls: string[] = [];
  readonly owner: Pool;

  constructor(databaseUrl: string, private readonly publicOrigin = 'http://localhost:5173') { this.owner = new Pool({ connectionString: databaseUrl }); }

  role(user: keyof EvaluationFixture['users']): TenantRole {
    if (user === 'lab') return 'lab_instructor';
    if (user === 'unassigned') return 'teacher';
    return ['admin', 'teacher'].includes(user) ? user as TenantRole : 'peer';
  }

  async start() {
    for (const id of [this.tenantId, this.otherTenantId]) await this.owner.query("INSERT INTO pulse.tenants(id,slug,name,oidc_issuer,oidc_client_id) VALUES($1,$2,'Evaluation fixture','https://evaluation.test','peerpulse')", [id, `evaluation-${id}`]);
    for (const [name, id] of Object.entries(this.users)) {
      await this.owner.query('INSERT INTO pulse.identities(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)', [id, 'https://evaluation.test', id, name]);
      for (const tenantId of [this.tenantId, this.otherTenantId]) await this.owner.query('INSERT INTO pulse.memberships(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, this.role(name as keyof EvaluationFixture['users'])]);
    }
    for (const tenantId of [this.tenantId, this.otherTenantId]) {
      await this.owner.query("INSERT INTO pulse.classes(tenant_id,id,name,term,created_by) VALUES($1,$2,'Class','2026',$3)", [tenantId, this.classId, this.users.admin]);
      await this.owner.query("INSERT INTO pulse.projects(tenant_id,id,class_id,title,max_team_size,created_by) VALUES($1,$2,$3,'Project',12,$4)", [tenantId, this.projectId, this.classId, this.users.admin]);
      await this.owner.query('INSERT INTO pulse.class_teachers(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, this.classId, this.users.teacher]);
      for (const user of ['presenter', 'peer', 'second'] as const) await this.owner.query('INSERT INTO pulse.class_enrollments(tenant_id,class_id,user_id) VALUES($1,$2,$3)', [tenantId, this.classId, this.users[user]]);
    }
    await this.owner.query("INSERT INTO pulse.teams(tenant_id,project_id,id,name,creation_hash,created_by) VALUES($1,$2,$3,'Presenters','fixture',$4)", [this.tenantId, this.projectId, this.teamId, this.users.admin]);
    await this.owner.query('INSERT INTO pulse.team_members(tenant_id,project_id,class_id,team_id,user_id) VALUES($1,$2,$3,$4,$5)', [this.tenantId, this.projectId, this.classId, this.teamId, this.users.presenter]);
    for (let index = 0; index < 2; index++) {
      const app = await createApplication(true);
      await app.listen(0, '127.0.0.1');
      this.apps.push(app);
      this.urls.push(await app.getUrl());
    }
    await this.publish(this.definition);
  }

  async request(path: string, user: keyof EvaluationFixture['users'] = 'peer', body?: unknown, server = 0, tenantId = this.tenantId) {
    const service = this.apps[server]!.get(LoginSessionService);
    const login = await service.create({ tenantId, userId: this.users[user], role: this.role(user), displayName: user });
    return fetch(`${this.urls[server]}/api/tenants/${tenantId}/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { cookie: `${service.cookieName(tenantId)}=${login.token}`, origin: this.publicOrigin, 'x-csrf-token': login.csrfToken, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  }

  async publish(definition: unknown) {
    const history = await (await this.request(`projects/${this.projectId}/rubrics`, 'teacher')).json();
    const response = await this.request(`projects/${this.projectId}/rubrics`, 'teacher', { id: randomUUID(), expectedVersion: history.versions[0]?.version ?? 0, definition });
    if (response.status !== 201) throw new Error(`Rubric fixture failed: ${response.status}`);
    return response.json();
  }

  async command(snapshot: MeetingSnapshotView, action: string, round = false): Promise<MeetingSnapshotView> {
    const path = `sessions/${snapshot.id}/${round ? `rounds/${snapshot.rounds[0]!.id}/` : ''}commands`;
    const response = await this.request(path, 'teacher', { expectedRevision: snapshot.revision, action });
    if (response.status !== 201) throw new Error(`Meeting fixture command ${action} failed: ${response.status}`);
    return response.json();
  }

  async round(evaluating = true) {
    let response = await this.request(`projects/${this.projectId}/sessions`, 'teacher', { id: randomUUID(), title: 'Evaluation day' });
    let snapshot: MeetingSnapshotView = await response.json();
    response = await this.request(`sessions/${snapshot.id}/rounds`, 'teacher', { id: randomUUID(), teamId: this.teamId, expectedRevision: snapshot.revision, presentationSeconds: 30, evaluationSeconds: 30 });
    snapshot = await response.json();
    snapshot = await this.command(await this.command(snapshot, 'open_lobby'), 'start_live');
    snapshot = await this.command(snapshot, 'start', true);
    if (evaluating) snapshot = await this.command(snapshot, 'open_evaluation', true);
    return { snapshot, roundId: snapshot.rounds[0]!.id, path: `sessions/${snapshot.id}/rounds/${snapshot.rounds[0]!.id}/evaluation` };
  }

  input(value = 4, feedback = 'Clear presentation') {
    return { id: randomUUID(), answers: [{ criterionId: this.ratingId, value }, { criterionId: this.textId, value: feedback }] };
  }

  async close() {
    await Promise.all(this.apps.map(app => app.close()));
    await this.owner.query('DELETE FROM pulse.classes WHERE tenant_id=ANY($1)', [[this.tenantId, this.otherTenantId]]);
    await this.owner.query('DELETE FROM pulse.tenants WHERE id=ANY($1)', [[this.tenantId, this.otherTenantId]]);
    await this.owner.query('DELETE FROM pulse.identities WHERE id=ANY($1)', [Object.values(this.users)]);
    await this.owner.end();
  }
}
