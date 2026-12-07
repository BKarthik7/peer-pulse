import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { verifyBackup } from './verify-backup.mjs';
import { preparePeerPulseGlobals } from './restore-globals.mjs';

const academicTables = ['tenants', 'identities', 'memberships', 'classes', 'class_teachers', 'class_enrollments', 'projects', 'teams', 'team_members', 'presentation_rounds', 'rubric_versions', 'project_rubrics', 'evaluation_submissions'];
function fingerprints(tables, schema) {
  return tables.map(table => `SELECT '${table}' AS name,count(*)::text AS rows,md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),'')) AS digest FROM ${schema}.${table} t`).join(' UNION ALL ') + ' ORDER BY name;';
}

/** Exercise a real restore in disposable storage; never cut over or mutate the source. */
export async function verifyRestore({ settings, context, kubectl }, directory) {
  const manifest = await verifyBackup(directory);
  assert(manifest.namespace === settings.namespace && manifest.context === context, 'Backup does not belong to this validation deployment');
  assert(context.startsWith('kind-'), 'Restore acceptance requires an isolated Kind context');
  const namespace = `peer-pulse-restore-${randomUUID().slice(0, 8)}`;
  const exec = (ns, pod, command, input) => kubectl(['exec', ...(input === undefined ? [] : ['-i']), '-n', ns, pod, '--', ...command], { input, capture: true, sensitive: true });
  const source = (database, query) => exec(settings.namespace, `${settings.prefix}-postgres-0`, ['psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'peerpulse_owner', '-d', database], query);
  const restored = (database, query) => exec(namespace, 'postgres', ['psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'peerpulse_owner', '-d', database], query);
  const academic = fingerprints(academicTables, 'pulse');
  const identity = fingerprints(['realm', 'user_entity', 'client'], 'public');
  const expectedAcademic = await source('peerpulse', academic);
  const expectedIdentity = await source('keycloak', identity);
  const started = Date.now();
  let created = false;
  let step = 'creating isolated restore storage';
  try {
    await kubectl(['create', 'namespace', namespace], { capture: true });
    created = true;
    const objects = [
      { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: 'deny-all', namespace }, spec: { podSelector: {}, policyTypes: ['Ingress', 'Egress'], ingress: [], egress: [] } },
      { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'postgres', namespace }, spec: {
        automountServiceAccountToken: false, restartPolicy: 'Never',
        securityContext: { runAsNonRoot: true, runAsUser: 70, runAsGroup: 70, fsGroup: 70, seccompProfile: { type: 'RuntimeDefault' } },
        containers: [{ name: 'postgres', image: 'postgres:18.7-alpine',
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
          env: [{ name: 'POSTGRES_USER', value: 'peerpulse_owner' }, { name: 'POSTGRES_DB', value: 'restore_validation' }, { name: 'POSTGRES_HOST_AUTH_METHOD', value: 'reject' }, { name: 'POSTGRES_PASSWORD', value: randomUUID() }, { name: 'PGDATA', value: '/var/lib/postgresql/restore' }, { name: 'POSTGRES_INITDB_ARGS', value: '--auth-host=reject --auth-local=trust' }],
          resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
          readinessProbe: { exec: { command: ['pg_isready', '-h', '127.0.0.1', '-U', 'peerpulse_owner', '-d', 'restore_validation'] }, periodSeconds: 2, failureThreshold: 60 },
          volumeMounts: [{ name: 'data', mountPath: '/var/lib/postgresql' }, { name: 'socket', mountPath: '/var/run/postgresql' }, { name: 'tmp', mountPath: '/tmp' }],
        }], volumes: [{ name: 'data', emptyDir: { sizeLimit: '2Gi' } }, { name: 'socket', emptyDir: { sizeLimit: '16Mi' } }, { name: 'tmp', emptyDir: { sizeLimit: '128Mi' } }],
      } },
    ];
    await kubectl(['apply', '-f', '-'], { input: JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects }), capture: true, sensitive: true });
    await kubectl(['wait', '-n', namespace, '--for=condition=Ready', 'pod/postgres', '--timeout=180s'], { capture: true });
    step = 'restoring globals and original object owners';
    assert.equal((await restored('restore_validation', "SELECT oid=10 FROM pg_roles WHERE rolname='peerpulse_owner';")).trim(), 't', 'Restore must preserve the original bootstrap identity');
    await restored('restore_validation', preparePeerPulseGlobals(await readFile(resolve(directory, 'globals.sql'))));
    await restored('restore_validation', 'CREATE DATABASE peerpulse OWNER peerpulse_owner; CREATE DATABASE keycloak OWNER keycloak;');
    for (const database of ['peerpulse', 'keycloak']) {
      step = `restoring ${database} archive`;
      await exec(namespace, 'postgres', ['pg_restore', '-U', 'peerpulse_owner', '-d', database, '--exit-on-error', '--single-transaction'], await readFile(resolve(directory, `${database}.dump`)));
    }
    await restored('restore_validation', 'REVOKE ALL ON DATABASE peerpulse FROM PUBLIC; GRANT CONNECT ON DATABASE peerpulse TO peerpulse_runtime; REVOKE ALL ON DATABASE keycloak FROM PUBLIC; GRANT CONNECT ON DATABASE keycloak TO keycloak;');
    step = 'comparing restored academic and identity data';
    assert.equal(await restored('peerpulse', academic), expectedAcademic, 'Restored academic data differs');
    assert.equal(await restored('keycloak', identity), expectedIdentity, 'Restored identity data differs');
    assert.equal((await restored('peerpulse', 'SELECT count(*)>0 FROM pulse.evaluation_submissions;')).trim(), 't', 'Restore exercise requires persisted evaluations');
    step = 'checking privileges, tenant isolation and session invalidation';
    await restored('peerpulse', await readFile('tests/restore-audit.sql'));
    console.log(`Isolated PostgreSQL restore passed: both databases, original definer owners, academic fingerprints, runtime RLS and invalidated sessions (${Math.ceil((Date.now() - started) / 1000)}s).`);
  } catch {
    throw new Error(`Database restore validation failed while ${step}; backup contents and credentials were suppressed.`);
  } finally {
    if (created) await kubectl(['delete', 'namespace', namespace, '--wait=true', '--timeout=120s'], { capture: true });
  }
}
