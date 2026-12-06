import { useState } from 'react';
import type { AcademicClassView, ProjectView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Empty, Field, Heading, LoadState, Notice } from './ui';
import { RosterPanel, TeachersPanel } from './roster-panel';
import { ProjectPanel } from './project-panel';

export function AcademicWorkspace() {
  const { api, login } = useWorkspace();
  const classes = useData((signal) => api.get<AcademicClassView[]>('classes', signal), [api]);
  const [selected, setSelected] = useState<AcademicClassView>();
  const [name, setName] = useState('');
  const [term, setTerm] = useState('');
  const action = useAction();
  const body = { name, term };
  const id = useCreationId(body);
  const staff = login.principal.role !== 'peer';
  return (
    <>
      <Heading eyebrow="Your learning space" title="Classes">
        <span className="pill">{classes.data?.length ?? '—'} classes</span>
      </Heading>
      <p className="lead small">Find your project, meet your team, and get ready to present.</p>
      <LoadState {...classes} retry={classes.reload} />
      {classes.data?.length === 0 && (
        <Empty>
          {staff
            ? 'Create your first class to get started.'
            : 'Your instructor will add you to a class. If a class is missing, check with them.'}
        </Empty>
      )}
      <div className="card-grid">
        {classes.data?.map((item) => (
          <button
            key={item.id}
            className={`card selection-card ${selected?.id === item.id ? 'selected' : ''}`}
            aria-pressed={selected?.id === item.id}
            onClick={() => setSelected(item)}
          >
            <span className="eyebrow">{item.term}</span>
            <strong>{item.name}</strong>
            <span className="text-link">Open class →</span>
          </button>
        ))}
      </div>
      {staff && (
        <details className="card compact">
          <summary>Create a class</summary>
          <form
            className="form-grid"
            onSubmit={(event) => {
              event.preventDefault();
              void action.run(async () => {
                const created = await api.post<AcademicClassView>('classes', { id, ...body });
                setName('');
                setTerm('');
                classes.reload();
                setSelected(created);
              });
            }}
          >
            <fieldset disabled={action.busy}>
              <Field label="Class name">
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field label="Term">
                <input
                  required
                  maxLength={80}
                  value={term}
                  onChange={(event) => setTerm(event.target.value)}
                  placeholder="e.g. Autumn 2026"
                />
              </Field>
              <button>Create class</button>
            </fieldset>
            <Notice error={action.error} />
          </form>
        </details>
      )}
      {selected && <ClassPanel key={selected.id} value={selected} />}
    </>
  );
}

function ClassPanel({ value }: { value: AcademicClassView }) {
  const { login } = useWorkspace();
  const [tab, setTab] = useState('projects');
  const manageMembers = ['admin', 'lab_instructor'].includes(login.principal.role);
  return (
    <section className="class-content">
      <Heading eyebrow={value.term} title={value.name} />
      <div className="tabs" role="group" aria-label="Class sections">
        {['projects', 'roster', ...(manageMembers ? ['teachers'] : [])].map((item) => (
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
      {tab === 'roster' ? (
        <RosterPanel classId={value.id} />
      ) : tab === 'teachers' ? (
        <TeachersPanel classId={value.id} />
      ) : (
        <ProjectsPanel classId={value.id} />
      )}
    </section>
  );
}

function ProjectsPanel({ classId }: { classId: string }) {
  const { api, login } = useWorkspace();
  const projects = useData(
    (signal) => api.get<ProjectView[]>(`classes/${classId}/projects`, signal),
    [api, classId],
  );
  const [selected, setSelected] = useState<ProjectView>();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [maxTeamSize, setSize] = useState(5);
  const action = useAction();
  const body = { title, description, maxTeamSize };
  const id = useCreationId(body);
  return (
    <>
      <LoadState {...projects} retry={projects.reload} />
      <div className="card-grid">
        {projects.data?.map((project) => (
          <button
            key={project.id}
            className={`card selection-card ${selected?.id === project.id ? 'selected' : ''}`}
            aria-pressed={selected?.id === project.id}
            onClick={() => setSelected(project)}
          >
            <span className="eyebrow">Up to {project.maxTeamSize} per team</span>
            <strong>{project.title}</strong>
            <span>{project.description || 'Team presentations and peer feedback.'}</span>
          </button>
        ))}
      </div>
      {projects.data?.length === 0 && (
        <Empty>
          No projects yet.{' '}
          {login.principal.role === 'peer'
            ? 'Your instructor will create one here.'
            : 'Create a project for this class.'}
        </Empty>
      )}
      {login.principal.role !== 'peer' && (
        <details className="card compact">
          <summary>Create a project</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void action.run(async () => {
                const project = await api.post<ProjectView>(`classes/${classId}/projects`, {
                  id,
                  ...body,
                });
                setTitle('');
                setDescription('');
                projects.reload();
                setSelected(project);
              });
            }}
          >
            <fieldset disabled={action.busy}>
              <Field label="Project title">
                <input
                  required
                  maxLength={200}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </Field>
              <Field label="Project description">
                <textarea
                  maxLength={10_000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </Field>
              <Field label="Maximum team size">
                <input
                  type="number"
                  required
                  min={1}
                  max={500}
                  value={maxTeamSize}
                  onChange={(event) => setSize(Number(event.target.value))}
                />
              </Field>
              <button>Create project</button>
            </fieldset>
            <Notice error={action.error} />
          </form>
        </details>
      )}
      {selected && <ProjectPanel key={selected.id} project={selected} />}
    </>
  );
}
