import { useState } from 'react';
import type { AcademicClassView, ProjectView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Empty, Field, Heading, LoadState, Notice } from './ui';
import { RosterPanel, TeachersPanel } from './roster-panel';
import { RouteLink, navigate, type WorkspaceRoute } from './routes';

export function AcademicWorkspace({ route }: { route: Extract<WorkspaceRoute, { kind: 'home' | 'class' }> }) {
  return route.kind === 'class' ? <ClassRoute key={route.id} route={route} /> : <ClassesHome />;
}

function ClassesHome() {
  const { api, login, institution } = useWorkspace();
  const classes = useData((signal) => api.get<AcademicClassView[]>('classes', signal), [api]);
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
      <ul className="resource-list" aria-label="Classes">
        {classes.data?.map((item) => (
          <li key={item.id}>
            <RouteLink
              href={`/t/${encodeURIComponent(institution.slug)}/classes/${item.id}`}
              className="resource-row"
            >
              <span className="resource-context">{item.term}</span>
              <strong>{item.name}</strong>
              <span className="resource-action" aria-hidden="true">Open class</span>
            </RouteLink>
          </li>
        ))}
      </ul>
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
                navigate(`/t/${encodeURIComponent(institution.slug)}/classes/${created.id}`);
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
    </>
  );
}

function ClassRoute({ route }: { route: Extract<WorkspaceRoute, { kind: 'class' }> }) {
  const { api } = useWorkspace();
  const value = useData((signal) => api.get<AcademicClassView>(`classes/${route.id}`, signal), [api, route.id]);
  return <>
    <LoadState {...value} retry={value.reload} />
    {value.data && !value.error && <ClassPanel value={value.data} section={route.section} />}
  </>;
}

function ClassPanel({ value, section }: { value: AcademicClassView; section: 'projects' | 'roster' | 'teachers' }) {
  const { login, institution } = useWorkspace();
  const manageMembers = ['admin', 'lab_instructor'].includes(login.principal.role);
  const base = `/t/${encodeURIComponent(institution.slug)}/classes/${value.id}`;
  return (
    <section className="class-content">
      <RouteLink className="text-link" href={`/t/${encodeURIComponent(institution.slug)}`}>← Classes</RouteLink>
      <Heading eyebrow={value.term} title={value.name} />
      <nav className="tabs" aria-label="Class sections">
        {['projects', 'roster', ...(manageMembers ? ['teachers'] : [])].map((item) => (
          <RouteLink
            key={item}
            href={item === 'projects' ? base : `${base}/${item}`}
            aria-current={section === item ? 'page' : undefined}
            className={section === item ? 'active' : 'secondary'}
          >
            {item[0]!.toUpperCase() + item.slice(1)}
          </RouteLink>
        ))}
      </nav>
      {section === 'roster' ? (
        <RosterPanel classId={value.id} />
      ) : section === 'teachers' && manageMembers ? (
        <TeachersPanel classId={value.id} />
      ) : section === 'teachers' ? (
        <Empty>This section is unavailable.</Empty>
      ) : (
        <ProjectsPanel classId={value.id} />
      )}
    </section>
  );
}

function ProjectsPanel({ classId }: { classId: string }) {
  const { api, login, institution } = useWorkspace();
  const projects = useData(
    (signal) => api.get<ProjectView[]>(`classes/${classId}/projects`, signal),
    [api, classId],
  );
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [maxTeamSize, setSize] = useState(5);
  const action = useAction();
  const body = { title, description, maxTeamSize };
  const id = useCreationId(body);
  return (
    <>
      <LoadState {...projects} retry={projects.reload} />
      <ul className="resource-list" aria-label="Projects">
        {projects.data?.map((project) => (
          <li key={project.id}>
            <RouteLink
              href={`/t/${encodeURIComponent(institution.slug)}/projects/${project.id}`}
              className="resource-row project-row"
            >
              <span className="resource-context">Up to {project.maxTeamSize} per team</span>
              <strong>{project.title}</strong>
              {project.description && <span className="resource-description">{project.description}</span>}
              <span className="resource-action" aria-hidden="true">Open project</span>
            </RouteLink>
          </li>
        ))}
      </ul>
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
                navigate(`/t/${encodeURIComponent(institution.slug)}/projects/${project.id}`);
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
    </>
  );
}
