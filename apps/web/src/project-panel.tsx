import { useState } from 'react';
import type { MeetingSnapshotView, ProjectView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Empty, Field, Heading, LoadState, Notice } from './ui';
import { TeamsPanel } from './teams-panel';
import { RubricEditor } from './rubric-editor';

export function ProjectPanel({ project }: { project: ProjectView }) {
  const { api, login, institution } = useWorkspace();
  const [tab, setTab] = useState('sessions');
  const [title, setTitle] = useState('');
  const sessions = useData(
    (signal) =>
      api.get<Array<Pick<MeetingSnapshotView, 'id' | 'title' | 'status'>>>(
        `projects/${project.id}/sessions`,
        signal,
      ),
    [api, project.id],
  );
  const action = useAction();
  const id = useCreationId({ title });
  const link = (sessionId: string) =>
    `/t/${encodeURIComponent(institution.slug)}/sessions/${sessionId}`;
  return (
    <section className="project-content">
      <Heading eyebrow="Project workspace" title={project.title} />
      <div className="tabs" role="group" aria-label="Project sections">
        {['sessions', 'teams', 'rubric'].map((item) => (
          <button
            key={item}
            className={tab === item ? 'active' : 'secondary'}
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
          >
            {item[0]!.toUpperCase() + item.slice(1)}
          </button>
        ))}
      </div>
      {tab === 'teams' ? (
        <TeamsPanel project={project} />
      ) : tab === 'rubric' ? (
        <RubricEditor projectId={project.id} />
      ) : (
        <section className="card">
          <h3>Presentation sessions</h3>
          <LoadState {...sessions} retry={sessions.reload} />
          {sessions.data?.length === 0 && (
            <Empty>
              No sessions yet.{' '}
              {login.principal.role === 'peer'
                ? 'Your instructor will open one here.'
                : 'Create a session when your teams are ready.'}
            </Empty>
          )}
          <ul className="session-list">
            {sessions.data?.map((session) => (
              <li key={session.id}>
                <div>
                  <strong>{session.title}</strong>
                  <span className={`pill ${session.status}`}>{session.status}</span>
                </div>
                <a className="button secondary" href={link(session.id)}>
                  {session.status === 'closed' ? 'View session' : 'Open session'} →
                </a>
              </li>
            ))}
          </ul>
          {login.principal.role !== 'peer' && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void action.run(async () => {
                  const session = await api.post<{ id: string }>(
                    `projects/${project.id}/sessions`,
                    { id, title },
                  );
                  location.assign(link(session.id));
                });
              }}
            >
              <fieldset disabled={action.busy}>
                <Field label="New session title">
                  <input
                    required
                    maxLength={200}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </Field>
                <button>Create session</button>
              </fieldset>
              <Notice error={action.error} />
            </form>
          )}
        </section>
      )}
    </section>
  );
}
