import { useState } from 'react';
import {
  TENANT_ROLES,
  type CursorPage,
  type MemberView,
  type TenantRole,
} from '@peer-pulse/contracts';
import { roleName, useWorkspace } from './workspace-context';
import { useAction, useData } from './hooks';
import { Field, Heading, LoadState, Notice } from './ui';

export function MembersPanel() {
  const { api, login } = useWorkspace();
  const [cursor, setCursor] = useState<string>();
  const members = useData(
    (signal) =>
      api.get<CursorPage<MemberView>>(
        `members?limit=50${cursor ? `&after=${cursor}` : ''}`,
        signal,
      ),
    [api, cursor],
  );
  const [subject, setSubject] = useState('');
  const [displayName, setName] = useState('');
  const [role, setRole] = useState<TenantRole>('peer');
  const [audit, setAudit] = useState(false);
  const [message, setMessage] = useState('');
  const action = useAction();
  const roles = login.principal.role === 'admin' ? TENANT_ROLES : (['teacher', 'peer'] as const);
  return (
    <>
      <Heading eyebrow="Institution administration" title="People & access" />
      <p className="lead small">
        Give each person the right access to this institution. Their roles in other institutions
        stay separate.
      </p>
      <section className="card">
        <h3>Institution members</h3>
        <LoadState {...members} retry={members.reload} />
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>Access</th>
              </tr>
            </thead>
            <tbody>
              {members.data?.items.map((person) => {
                const editable =
                  login.principal.role === 'admin' || ['teacher', 'peer'].includes(person.role);
                return (
                  <tr key={person.userId}>
                    <td>
                      <strong>{person.displayName}</strong>
                      <span className="muted block">{person.subject}</span>
                    </td>
                    <td>
                      {editable ? (
                        <select
                          aria-label={`Role for ${person.displayName}`}
                          disabled={action.busy}
                          value={person.role}
                          onChange={(event) => {
                            const selected = event.target.value;
                            void action.run(async () => {
                              await api.patch(`members/${person.userId}`, { role: selected });
                              members.reload();
                            });
                          }}
                        >
                          {roles.map((value) => (
                            <option key={value} value={value}>
                              {roleName(value)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        roleName(person.role)
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <button
                          className="secondary"
                          disabled={action.busy}
                          onClick={() => {
                            void action.run(async () => {
                              await api.patch(`members/${person.userId}`, {
                                active: !person.active,
                              });
                              members.reload();
                            });
                          }}
                        >
                          {person.active
                            ? `Suspend ${person.displayName}`
                            : `Restore ${person.displayName}`}
                        </button>
                      ) : person.active ? (
                        'Active'
                      ) : (
                        'Suspended'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="button-row">
          {cursor && (
            <button className="secondary" onClick={() => setCursor(undefined)}>
              First members page
            </button>
          )}
          {members.data?.nextCursor && (
            <button className="secondary" onClick={() => setCursor(members.data!.nextCursor!)}>
              Next members page
            </button>
          )}
        </div>
      </section>
      <section className="card">
        <h3>Add an institution member</h3>
        <p>
          Use the exact subject from the institution's sign-in provider. Adding a member here grants
          application access; it does not create their sign-in account.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              await api.post('members', { subject, displayName, role });
              setSubject('');
              setName('');
              setMessage('Institution member added.');
              members.reload();
            });
          }}
        >
          <fieldset disabled={action.busy}>
            <Field label="Sign-in subject">
              <input
                required
                maxLength={255}
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field label="Display name">
              <input
                required
                maxLength={200}
                value={displayName}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label="Institution role">
              <select value={role} onChange={(event) => setRole(event.target.value as TenantRole)}>
                {roles.map((value) => (
                  <option key={value} value={value}>
                    {roleName(value)}
                  </option>
                ))}
              </select>
            </Field>
            <button>Add member</button>
          </fieldset>
        </form>
        <Notice error={action.error}>{message}</Notice>
      </section>
      <button className="secondary" onClick={() => setAudit((value) => !value)}>
        {audit ? 'Hide recent activity' : 'View recent activity'}
      </button>
      {audit && <AuditPanel />}
    </>
  );
}

function AuditPanel() {
  const { api } = useWorkspace();
  const activity = useData(
    (signal) =>
      api.get<Array<{ id: string; event: string; createdAt: string; traceId?: string | null }>>(
        'members/audit',
        signal,
      ),
    [api],
  );
  return (
    <section className="card">
      <h3>Recent institution activity</h3>
      <LoadState {...activity} retry={activity.reload} />
      <ul className="activity-list">
        {activity.data?.map((entry) => (
          <li key={entry.id}>
            <span>{entry.event.replaceAll('.', ' · ')}</span>
            <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>
            {entry.traceId && (
              <details>
                <summary>Support trace</summary>
                <code>{entry.traceId}</code>
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
