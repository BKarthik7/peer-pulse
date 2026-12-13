import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

export type WorkspaceRoute =
  | { kind: 'home'; slug: string }
  | { kind: 'people'; slug: string }
  | { kind: 'class'; slug: string; id: string; section: 'projects' | 'roster' | 'teachers' }
  | { kind: 'project'; slug: string; id: string; section: 'sessions' | 'teams' | 'rubric' }
  | { kind: 'session'; slug: string; id: string }
  | { kind: 'missing'; slug: string };

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function parseRoute(pathname: string): WorkspaceRoute | null {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] !== 't' || !parts[1]) return null;
  let slug: string;
  try { slug = decodeURIComponent(parts[1]); } catch { return null; }
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return null;
  if (parts.length === 2) return { kind: 'home', slug };
  if (parts.length === 3 && parts[2] === 'people') return { kind: 'people', slug };
  if (parts.length === 4 && parts[2] === 'sessions' && uuid.test(parts[3]!))
    return { kind: 'session', slug, id: parts[3]! };
  if (parts.length === 4 || parts.length === 5) {
    const [, , resource, id, section] = parts;
    if (!id || !uuid.test(id)) return { kind: 'missing', slug };
    if (resource === 'classes' && (!section || ['roster', 'teachers'].includes(section)))
      return { kind: 'class', slug, id, section: (section ?? 'projects') as 'projects' | 'roster' | 'teachers' };
    if (resource === 'projects' && (!section || ['teams', 'rubric'].includes(section)))
      return { kind: 'project', slug, id, section: (section ?? 'sessions') as 'sessions' | 'teams' | 'rubric' };
  }
  return { kind: 'missing', slug };
}

export function useRoute(): WorkspaceRoute | null {
  const [pathname, setPathname] = useState(location.pathname);
  useEffect(() => {
    const changed = () => setPathname(location.pathname);
    window.addEventListener('popstate', changed);
    window.addEventListener('peer-pulse:navigate', changed);
    return () => {
      window.removeEventListener('popstate', changed);
      window.removeEventListener('peer-pulse:navigate', changed);
    };
  }, []);
  return parseRoute(pathname);
}

export function navigate(path: string): void {
  if (location.pathname === path) return;
  history.pushState(null, '', path);
  window.dispatchEvent(new Event('peer-pulse:navigate'));
  window.scrollTo(0, 0);
}

export function RouteLink(props: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { href, onClick, ...rest } = props;
  const clicked = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || !href || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || rest.target || rest.download) return;
    const target = new URL(href, location.href);
    if (target.origin !== location.origin || target.search || target.hash) return;
    event.preventDefault();
    navigate(target.pathname);
  };
  return <a {...rest} href={href} onClick={clicked} />;
}
