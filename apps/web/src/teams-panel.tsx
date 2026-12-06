import { useState } from 'react';
import type { ProjectView, RosterMemberView, TeamView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Empty, Field, LoadState, Notice } from './ui';

export function TeamsPanel({ project }: { project: ProjectView }) {
  const { api, login } = useWorkspace();
  const teams = useData(
    (signal) => api.get<TeamView[]>(`projects/${project.id}/teams`, signal),
    [api, project.id],
  );
  const roster = useData(
    (signal) => api.get<RosterMemberView[]>(`classes/${project.classId}/roster`, signal),
    [api, project.classId],
  );
  const [name, setName] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const action = useAction();
  const staff = login.principal.role !== 'peer';
  const ownTeam = teams.data?.find((team) =>
    team.members.some((person) => person.userId === login.principal.userId),
  );
  const assigned = new Set(
    teams.data?.flatMap((team) => team.members.map((person) => person.userId)),
  );
  const eligible = roster.data?.filter((person) => !assigned.has(person.userId)) ?? [];
  const body = { name, ...(staff ? { memberIds: members } : {}) };
  const id = useCreationId(body);
  return (
    <section>
      <LoadState {...teams} retry={teams.reload} />
      <div className="card-grid">
        {teams.data?.map((team) => (
          <TeamCard
            key={team.id}
            team={team}
            project={project}
            eligible={eligible}
            canJoin={!staff && !ownTeam && team.members.length < project.maxTeamSize}
            reload={teams.reload}
          />
        ))}
      </div>
      {teams.data?.length === 0 && (
        <Empty>No teams yet. Start one and invite your classmates to join.</Empty>
      )}
      {(staff || !ownTeam) && (
        <section className="card">
          <h3>Create a team</h3>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void action.run(async () => {
                await api.post(`projects/${project.id}/teams`, { id, ...body });
                setName('');
                setMembers([]);
                teams.reload();
              });
            }}
          >
            <fieldset disabled={action.busy}>
              <Field label="Team name">
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              {staff && (
                <div>
                  <p>Select up to {project.maxTeamSize} students.</p>
                  <LoadState {...roster} retry={roster.reload} />
                  <div className="checkbox-list">
                    {eligible.map((person) => (
                      <label key={person.userId}>
                        <input
                          type="checkbox"
                          checked={members.includes(person.userId)}
                          disabled={
                            !members.includes(person.userId) &&
                            members.length >= project.maxTeamSize
                          }
                          onChange={(event) =>
                            setMembers((previous) =>
                              event.target.checked
                                ? [...previous, person.userId]
                                : previous.filter((id) => id !== person.userId),
                            )
                          }
                        />
                        {person.displayName}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <button>Create team</button>
            </fieldset>
            <Notice error={action.error} />
          </form>
        </section>
      )}
    </section>
  );
}

function TeamCard({
  team,
  project,
  eligible,
  canJoin,
  reload,
}: {
  team: TeamView;
  project: ProjectView;
  eligible: RosterMemberView[];
  canJoin: boolean;
  reload: () => void;
}) {
  const { api, login } = useWorkspace();
  const action = useAction();
  const [selected, setSelected] = useState('');
  const staff = login.principal.role !== 'peer';
  const base = `projects/${project.id}/teams/${team.id}/members`;
  return (
    <section className="card">
      <div className="section-heading">
        <h3>{team.name}</h3>
        <span className="pill">
          {team.members.length} / {project.maxTeamSize}
        </span>
      </div>
      <ul className="people-list">
        {team.members.map((person) => (
          <li key={person.userId}>
            <span>
              {person.displayName}
              {!person.active && ' (inactive)'}
            </span>
            {(staff || person.userId === login.principal.userId) && (
              <button
                className="text-button"
                disabled={action.busy}
                onClick={() => {
                  void action.run(async () => {
                    await api.delete(`${base}/${person.userId}`);
                    reload();
                  });
                }}
              >
                {staff ? `Remove ${person.displayName}` : 'Leave team'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {canJoin && (
        <button
          disabled={action.busy}
          onClick={() => {
            void action.run(async () => {
              await api.post(base, {});
              reload();
            });
          }}
        >
          Join {team.name}
        </button>
      )}
      {staff && team.members.length < project.maxTeamSize && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              await api.post(base, { userId: selected });
              setSelected('');
              reload();
            });
          }}
        >
          <Field label={`Add student to ${team.name}`}>
            <select required value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Choose an unassigned student</option>
              {eligible.map((person) => (
                <option key={person.userId} value={person.userId}>
                  {person.displayName}
                </option>
              ))}
            </select>
          </Field>
          <button className="secondary" disabled={action.busy || !selected}>
            Add to team
          </button>
        </form>
      )}
      <Notice error={action.error} />
    </section>
  );
}
