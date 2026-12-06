import { useEffect, useState } from 'react';
import type { RubricCriterion, RubricDefinition, RubricHistoryView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Field, LoadState, Notice } from './ui';

function criterion(type: 'rating' | 'text'): RubricCriterion {
  const common = { id: crypto.randomUUID(), label: '', required: type === 'rating' };
  return type === 'rating'
    ? { ...common, type, min: 1, max: 5, weight: 1 }
    : { ...common, type, maxLength: 2000 };
}

export function RubricEditor({ projectId }: { projectId: string }) {
  const { api, login } = useWorkspace();
  const history = useData(
    (signal) => api.get<RubricHistoryView>(`projects/${projectId}/rubrics`, signal),
    [api, projectId],
  );
  const [definition, setDefinition] = useState<RubricDefinition>(() => ({
    title: 'Presentation feedback',
    criteria: [
      { ...criterion('rating'), label: 'Clarity' },
      { ...criterion('text'), label: 'Constructive feedback' },
    ],
  }));
  const [message, setMessage] = useState('');
  const action = useAction();
  const latest = history.data?.versions.find(
    (version) => version.id === history.data?.currentVersionId,
  );
  const body = { expectedVersion: latest?.version ?? 0, definition };
  const id = useCreationId(body);
  useEffect(() => {
    if (latest) setDefinition(structuredClone(latest.definition));
  }, [latest]);
  const change = (
    id: string,
    patch: Partial<{
      label: string;
      required: boolean;
      min: number;
      max: number;
      weight: number;
      maxLength: number;
    }>,
  ) =>
    setDefinition((previous) => ({
      ...previous,
      criteria: previous.criteria.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  const editable = login.principal.role !== 'peer';
  if (!editable && !latest)
    return (
      <section className="card">
        <h3>Evaluation rubric</h3>
        <LoadState {...history} retry={history.reload} />
        {!history.loading && <p>No rubric has been published for this project yet.</p>}
      </section>
    );
  return (
    <section className="card">
      <h3>Evaluation rubric</h3>
      <p>
        Each presentation freezes the rubric when it starts. Publishing a new version updates future
        rounds.
      </p>
      <LoadState {...history} retry={history.reload} />
      {latest && <p className="pill">Current version {latest.version}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            const result = await api.post<{ version: number }>(`projects/${projectId}/rubrics`, {
              id,
              ...body,
            });
            setMessage(`Published rubric version ${result.version}.`);
            history.reload();
          });
        }}
      >
        <fieldset disabled={!editable || action.busy || history.loading}>
          <Field label="Rubric title">
            <input
              required
              maxLength={200}
              value={definition.title}
              onChange={(event) =>
                setDefinition((previous) => ({ ...previous, title: event.target.value }))
              }
            />
          </Field>
          {definition.criteria.map((item, index) => (
            <section className="criterion" key={item.id}>
              <div className="section-heading">
                <h4>
                  {index + 1}. {item.type === 'rating' ? 'Rating' : 'Text response'}
                </h4>
                {editable && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={definition.criteria.length === 1}
                    onClick={() =>
                      setDefinition((previous) => ({
                        ...previous,
                        criteria: previous.criteria.filter((field) => field.id !== item.id),
                      }))
                    }
                  >
                    Remove field {index + 1}
                  </button>
                )}
              </div>
              <Field label={`Field ${index + 1} label`}>
                <input
                  required
                  maxLength={240}
                  value={item.label}
                  onChange={(event) => change(item.id, { label: event.target.value })}
                />
              </Field>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={item.required}
                  onChange={(event) => change(item.id, { required: event.target.checked })}
                />
                Required response
              </label>
              {item.type === 'rating' ? (
                <div className="form-grid">
                  <Field label={`Field ${index + 1} minimum`}>
                    <input
                      type="number"
                      required
                      min={0}
                      max={9}
                      value={item.min}
                      onChange={(event) => change(item.id, { min: Number(event.target.value) })}
                    />
                  </Field>
                  <Field label={`Field ${index + 1} maximum`}>
                    <input
                      type="number"
                      required
                      min={item.min + 1}
                      max={10}
                      value={item.max}
                      onChange={(event) => change(item.id, { max: Number(event.target.value) })}
                    />
                  </Field>
                  <Field label={`Field ${index + 1} weight`}>
                    <input
                      type="number"
                      required
                      min={1}
                      max={100}
                      value={item.weight}
                      onChange={(event) => change(item.id, { weight: Number(event.target.value) })}
                    />
                  </Field>
                </div>
              ) : (
                <Field label={`Field ${index + 1} text limit`}>
                  <input
                    type="number"
                    required
                    min={1}
                    max={4000}
                    value={item.maxLength}
                    onChange={(event) => change(item.id, { maxLength: Number(event.target.value) })}
                  />
                </Field>
              )}
            </section>
          ))}
          {editable && (
            <>
              <div className="button-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={definition.criteria.length >= 30}
                  onClick={() =>
                    setDefinition((previous) => ({
                      ...previous,
                      criteria: [...previous.criteria, criterion('rating')],
                    }))
                  }
                >
                  Add rating field
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={definition.criteria.length >= 30}
                  onClick={() =>
                    setDefinition((previous) => ({
                      ...previous,
                      criteria: [...previous.criteria, criterion('text')],
                    }))
                  }
                >
                  Add text field
                </button>
              </div>
              <p className="muted">
                Include at least one required rating. Higher weights give a rating more influence on
                the score.
              </p>
              <button
                disabled={
                  !definition.criteria.some((item) => item.type === 'rating' && item.required)
                }
              >
                Publish rubric version
              </button>
            </>
          )}
        </fieldset>
        <Notice error={action.error}>{message}</Notice>
      </form>
      {history.data && history.data.versions.length > 1 && (
        <details>
          <summary>Published versions</summary>
          <ul>
            {history.data.versions.map((version) => (
              <li key={version.id}>
                Version {version.version} · {version.definition.title} ·{' '}
                {new Date(version.createdAt).toLocaleDateString()}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
