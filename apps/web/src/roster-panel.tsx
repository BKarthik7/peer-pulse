import { useState } from 'react';
import type {
  CursorPage,
  MemberView,
  RosterMemberView,
  RosterPreview,
} from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useData } from './hooks';
import { Empty, Field, LoadState, Notice } from './ui';

export function RosterPanel({ classId }: { classId: string }) {
  const { api, login } = useWorkspace();
  const roster = useData(
    (signal) => api.get<RosterMemberView[]>(`classes/${classId}/roster`, signal),
    [api, classId],
  );
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<RosterPreview>();
  const [message, setMessage] = useState('');
  const action = useAction();
  const update = (value: string) => {
    setCsv(value);
    setPreview(undefined);
    setMessage('');
  };
  return (
    <section className="card">
      <h3>Class roster</h3>
      <LoadState {...roster} retry={roster.reload} />
      {roster.data?.length === 0 && <Empty>No students have been enrolled.</Empty>}
      <ul className="people-list">
        {roster.data?.map((person) => (
          <li key={person.userId}>
            <strong>{person.displayName}</strong>
            <span className="muted">{person.studentReference}</span>
          </li>
        ))}
      </ul>
      {login.principal.role !== 'peer' && (
        <details>
          <summary>Import students from CSV</summary>
          <p>
            Include <code>subject,display_name</code> and optionally <code>student_reference</code>.
            Use each student's exact institution sign-in subject. Up to 500 rows per import.
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void action.run(async () => {
                setPreview(
                  await api.post<RosterPreview>(`classes/${classId}/roster/preview`, { csv }),
                );
              });
            }}
          >
            <fieldset disabled={action.busy}>
              <Field label="Choose roster CSV">
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file)
                      void action.run(async () => {
                        if (file.size > 1_000_000) throw new Error('File exceeds limit');
                        update(await file.text());
                      });
                  }}
                />
              </Field>
              <Field label="Roster CSV">
                <textarea
                  required
                  maxLength={600_000}
                  rows={7}
                  value={csv}
                  onChange={(event) => update(event.target.value)}
                  placeholder={'subject,display_name\nstudent-subject,Student name'}
                />
              </Field>
              <button>Preview import</button>
            </fieldset>
          </form>
          {preview && (
            <div className="import-preview">
              <h4>{preview.rowCount} rows checked</h4>
              {preview.errors.map((error, index) => (
                <Notice key={index} error={`Row ${error.row}: ${error.message}`} />
              ))}
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Name</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.slice(0, 50).map((row) => (
                      <tr key={row.row}>
                        <td>{row.row}</td>
                        <td>{row.displayName}</td>
                        <td>
                          {row.action === 'provision'
                            ? 'Create peer & enrol'
                            : 'Enrol existing peer'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.rows.length > 50 && <p>Showing the first 50 rows.</p>}
              <button
                disabled={action.busy || preview.errors.length > 0}
                onClick={() => {
                  void action.run(async () => {
                    const result = await api.post<{ imported: number }>(
                      `classes/${classId}/roster/import`,
                      { csv, digest: preview.digest },
                    );
                    roster.reload();
                    setPreview(undefined);
                    setMessage(`Imported ${result.imported} students.`);
                  });
                }}
              >
                Import checked roster
              </button>
            </div>
          )}
          <Notice error={action.error}>{message}</Notice>
        </details>
      )}
    </section>
  );
}

export function TeachersPanel({ classId }: { classId: string }) {
  const { api } = useWorkspace();
  const [cursor, setCursor] = useState<string>();
  const [teacherId, setTeacherId] = useState('');
  const assigned = useData(
    (signal) =>
      api.get<Array<{ userId: string; displayName: string }>>(
        `classes/${classId}/teachers`,
        signal,
      ),
    [api, classId],
  );
  const members = useData(
    (signal) =>
      api.get<CursorPage<MemberView>>(
        `members?limit=100${cursor ? `&after=${cursor}` : ''}`,
        signal,
      ),
    [api, cursor],
  );
  const action = useAction();
  return (
    <section className="card">
      <h3>Assigned teachers</h3>
      <LoadState {...assigned} retry={assigned.reload} />
      <ul className="people-list">
        {assigned.data?.map((person) => (
          <li key={person.userId}>
            <strong>{person.displayName}</strong>
            <button
              className="secondary"
              disabled={action.busy}
              onClick={() => {
                void action.run(async () => {
                  await api.delete(`classes/${classId}/teachers/${person.userId}`);
                  assigned.reload();
                });
              }}
            >
              Remove assignment
            </button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            await api.post(`classes/${classId}/teachers`, { userId: teacherId });
            assigned.reload();
            setTeacherId('');
          });
        }}
      >
        <fieldset disabled={action.busy}>
          <Field label="Assign a teacher">
            <select
              required
              value={teacherId}
              onChange={(event) => setTeacherId(event.target.value)}
            >
              <option value="">Choose an active teacher</option>
              {members.data?.items
                .filter(
                  (member) =>
                    member.active &&
                    member.role === 'teacher' &&
                    !assigned.data?.some((person) => person.userId === member.userId),
                )
                .map((person) => (
                  <option key={person.userId} value={person.userId}>
                    {person.displayName}
                  </option>
                ))}
            </select>
          </Field>
          <button disabled={!teacherId}>Assign teacher</button>
        </fieldset>
      </form>
      <LoadState {...members} retry={members.reload} />
      <div className="button-row">
        {cursor && (
          <button className="secondary" onClick={() => setCursor(undefined)}>
            First people page
          </button>
        )}
        {members.data?.nextCursor && (
          <button className="secondary" onClick={() => setCursor(members.data!.nextCursor!)}>
            More people
          </button>
        )}
      </div>
      <Notice error={action.error} />
    </section>
  );
}
