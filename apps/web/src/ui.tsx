import { cloneElement, useId, type ReactElement, type ReactNode } from 'react';

export function Notice({ error, children }: { error?: string; children?: ReactNode }) {
  return error ? (
    <p className="notice error" role="alert">
      {error}
    </p>
  ) : children ? (
    <p className="notice" role="status">
      {children}
    </p>
  ) : null;
}
export function LoadState({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  return (
    <>
      {loading && (
        <p role="status" className="muted">
          Loading…
        </p>
      )}
      {error && (
        <div>
          <Notice error={error} />
          <button className="secondary" onClick={retry}>
            Try again
          </button>
        </div>
      )}
    </>
  );
}
export function Heading({
  eyebrow,
  title,
  children,
}: {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="section-heading">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2>{title}</h2>
      </div>
      {children}
    </div>
  );
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}
