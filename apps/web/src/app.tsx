import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { InstitutionView, LoginSessionView, ProjectView } from '@peer-pulse/contracts';
import { ApiRequestError } from './api-request-error';
import { describeError, readJson, TenantApi } from './tenant-api';
import { WorkspaceContext, roleName, useWorkspace } from './workspace-context';
import { Empty, Field, LoadState, Notice } from './ui';
import { useAction, useData } from './hooks';
import { AcademicWorkspace } from './academic-workspace';
import { MembersPanel } from './members-panel';
import { ProjectPanel } from './project-panel';
import { RouteLink, useRoute, type WorkspaceRoute } from './routes';
const SessionPage = lazy(() =>
  import('./session-page').then((module) => ({ default: module.SessionPage })),
);

export function App() {
  const route = useRoute();
  return route ? <Institution key={route.slug} route={route} /> : <Welcome />;
}

function Welcome() {
  const [slug, setSlug] = useState('');
  return (
    <main className="welcome">
      <a className="brand" href="/">
        Peer<span>Pulse</span>
      </a>
      <div className="welcome-grid">
        <section className="welcome-intro">
          <h1>Present work.<br />Hear every voice.</h1>
          <p className="lead">
            A shared place for class presentations, live discussion, and peer feedback.
          </p>
          <p className="welcome-note">Join your institution to find your classes and sessions.</p>
        </section>
        <section className="card sign-in">
          <h2>Find your institution</h2>
          <p className="muted">Enter the short institution address your instructor shared.</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              location.assign(`/t/${encodeURIComponent(slug.trim().toLowerCase())}`);
            }}
          >
            <Field label="Institution address">
              <input
                name="institution"
                required
                maxLength={63}
                pattern="[A-Za-z0-9](?:[A-Za-z0-9]|-){0,62}"
                title="Use letters, numbers, and hyphens, up to 63 characters."
                value={slug}
                onChange={(event) => setSlug(event.target.value)}
                autoComplete="organization"
                placeholder="your-institution"
              />
            </Field>
            <button type="submit">Continue</button>
          </form>
        </section>
      </div>
      <footer>PeerPulse · Class presentations and feedback</footer>
    </main>
  );
}

function Institution({ route }: { route: WorkspaceRoute }) {
  const { slug } = route;
  const [institution, setInstitution] = useState<InstitutionView>();
  const [login, setLogin] = useState<LoginSessionView>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [logoutMessage, setLogoutMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const tenant = await readJson<InstitutionView>(
          `/api/tenants/${encodeURIComponent(slug)}`,
          {},
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setInstitution(tenant);
        try {
          const value = await readJson<LoginSessionView>(
            `/api/tenants/${tenant.id}/auth/session`,
            {},
            controller.signal,
          );
          if (!controller.signal.aborted) setLogin(value);
        } catch (failure) {
          if (!(failure instanceof ApiRequestError && failure.status === 401)) throw failure;
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(describeError(failure));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [slug]);
  if (login && institution)
    return (
      <SignedIn
        key={login.sessionId}
        institution={institution}
        initialLogin={login}
        route={route}
        ended={(message) => {
          setLogin(undefined);
          setLogoutMessage(message ?? '');
        }}
      />
    );
  return (
    <main className="welcome">
      <a className="brand" href="/">
        Peer<span>Pulse</span>
      </a>
      <section className="card sign-in">
        <h1>{institution?.name ?? 'Find your place'}</h1>
        {loading && <p role="status">Opening your workspace…</p>}
        <Notice error={error} />
        <Notice>{logoutMessage || (new URLSearchParams(location.search).has('signedOut')
          ? 'You have signed out of this institution.' : '')}</Notice>
        {institution && !loading && (
          <>
            <p>Sign in with your institution account to continue.</p>
            <a
              className="button"
              href={`/auth/${encodeURIComponent(slug)}/start${route.kind !== 'home' && route.kind !== 'missing' ? `?returnTo=${encodeURIComponent(location.pathname)}` : ''}`}
            >
              Sign in with institution
            </a>
          </>
        )}
        <a className="text-link" href="/">
          Choose another institution
        </a>
      </section>
    </main>
  );
}

function SignedIn({
  institution,
  initialLogin,
  route,
  ended,
}: {
  institution: InstitutionView;
  initialLogin: LoginSessionView;
  route: WorkspaceRoute;
  ended: (message?: string) => void;
}) {
  const [login, setLogin] = useState(initialLogin);
  const [authError, setAuthError] = useState('');
  const action = useAction();
  const api = useMemo(
    () => new TenantApi(institution.id, () => initialLogin.csrfToken),
    [institution.id, initialLogin.csrfToken],
  );
  useEffect(() => {
    const channel = new BroadcastChannel(`peer-pulse-auth-${institution.id}`);
    channel.onmessage = (event) => {
      if (event.data === 'signed-out') ended();
    };
    return () => channel.close();
  }, [institution.id, ended]);
  const announceSignOut = () => {
    const channel = new BroadcastChannel(`peer-pulse-auth-${institution.id}`);
    channel.postMessage('signed-out');
    channel.close();
  };
  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        const value = await api.get<LoginSessionView>('auth/session', controller.signal);
        if (!controller.signal.aborted) {
          setLogin(value);
          setAuthError('');
        }
      } catch (failure) {
        if (!controller.signal.aborted) {
          if (failure instanceof ApiRequestError && [401, 403].includes(failure.status)) ended();
          else setAuthError(describeError(failure));
        }
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => {
      void refresh();
    }, 15_000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [api]);
  const staff = ['admin', 'lab_instructor'].includes(login.principal.role);
  return (
    <WorkspaceContext.Provider value={{ institution, login, api }}>
      <div className="app-shell">
        <header className="app-header">
          <RouteLink className="brand" href={`/t/${encodeURIComponent(institution.slug)}`}>
            Peer<span>Pulse</span>
          </RouteLink>
          <div className="institution-name">{institution.name}</div>
          <div className="account">
            <div>
              <strong>{login.principal.displayName}</strong>
              <span>{roleName(login.principal.role)}</span>
            </div>
            <button
              className="secondary"
              disabled={action.busy}
              onClick={() => {
                void action.run(async () => {
                  let logoutUrl: string | null;
                  try {
                    ({ logoutUrl } = await readJson<{ logoutUrl: string | null }>(
                      `/auth/${encodeURIComponent(institution.slug)}/logout`,
                      { method: 'POST', headers: { 'x-csrf-token': login.csrfToken } },
                    ));
                  } catch (failure) {
                    if (!(failure instanceof ApiRequestError && failure.status === 401)) throw failure;
                    logoutUrl = null;
                  }
                  announceSignOut();
                  ended(logoutUrl ? undefined : 'Your PeerPulse session ended. Your institution sign-in may still be active.');
                  if (logoutUrl) location.assign(logoutUrl);
                });
              }}
            >
              Sign out
            </button>
          </div>
        </header>
        <nav className="workspace-nav" aria-label="Workspace">
          <RouteLink
            href={`/t/${encodeURIComponent(institution.slug)}`}
            aria-current={route.kind === 'home' || route.kind === 'class' || route.kind === 'project' ? 'page' : undefined}
          >
            Classes
          </RouteLink>
          {staff && (
            <RouteLink href={`/t/${encodeURIComponent(institution.slug)}/people`}
              aria-current={route.kind === 'people' ? 'page' : undefined}>
              People & access
            </RouteLink>
          )}
          <a href="/">Switch institution</a>
        </nav>
        <main className="workspace-main">
          <Notice error={authError || action.error} />
          <div key={login.principal.role}>
            {route.kind === 'session' ? (
              <Suspense fallback={<p role="status">Opening your session…</p>}>
                <SessionPage sessionId={route.id} />
              </Suspense>
            ) : route.kind === 'people' && staff ? (
              <MembersPanel />
            ) : route.kind === 'project' ? (
              <ProjectRoute key={route.id} route={route} />
            ) : route.kind === 'home' || route.kind === 'class' ? (
              <AcademicWorkspace route={route} />
            ) : (
              <Empty>This page is unavailable. Return to your classes.</Empty>
            )}
          </div>
        </main>
        <footer className="app-footer">PeerPulse · {institution.name}</footer>
      </div>
    </WorkspaceContext.Provider>
  );
}

function ProjectRoute({ route }: { route: Extract<WorkspaceRoute, { kind: 'project' }> }) {
  const { api } = useWorkspace();
  const project = useData((signal) => api.get<ProjectView>(`projects/${route.id}`, signal), [api, route.id]);
  return <>
    <LoadState {...project} retry={project.reload} />
    {project.data && !project.error && <ProjectPanel project={project.data} section={route.section} />}
  </>;
}
