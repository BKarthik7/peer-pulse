import { useEffect, useState } from 'react';
import type {
  EvaluationAnswerView,
  EvaluationReceiptView,
  PresentationRoundView,
  RubricVersionView,
  ResultsView,
} from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Empty, Field, LoadState, Notice } from './ui';

export function EvaluationPanel({
  sessionId,
  round,
  expired,
}: {
  sessionId: string;
  round: PresentationRoundView;
  expired: boolean;
}) {
  const { api } = useWorkspace();
  const base = `sessions/${sessionId}/rounds/${round.id}`;
  const rubric = useData(
    (signal) => api.get<RubricVersionView>(`${base}/rubric`, signal),
    [api, base],
  );
  const own = useData(
    (signal) => api.get<{ submission: EvaluationReceiptView | null }>(`${base}/evaluation`, signal),
    [api, base],
  );
  const [values, setValues] = useState<Record<string, string | number>>({});
  const [receipt, setReceipt] = useState<EvaluationReceiptView | null>(null);
  const action = useAction();
  const answers: EvaluationAnswerView[] =
    rubric.data?.definition.criteria.flatMap((criterion) =>
      values[criterion.id] === undefined || values[criterion.id] === ''
        ? []
        : [{ criterionId: criterion.id, value: values[criterion.id]! }],
    ) ?? [];
  const id = useCreationId({ answers });
  useEffect(() => {
    if (own.data) setReceipt(own.data.submission);
  }, [own.data]);
  return (
    <section className="card evaluation-panel">
      <p className="eyebrow">Peer perspective</p>
      <h3>{rubric.data?.definition.title ?? 'Your feedback'}</h3>
      <LoadState {...rubric} retry={rubric.reload} />
      <LoadState {...own} retry={own.reload} />
      {receipt ? (
        <>
          <Notice>Your response is saved. Thank you for sharing your perspective.</Notice>
          <p className="muted">Submitted {new Date(receipt.submittedAt).toLocaleString()}</p>
          <dl className="answers-list">
            {rubric.data?.definition.criteria.map((criterion) => (
              <div key={criterion.id}>
                <dt>{criterion.label}</dt>
                <dd>
                  {receipt.answers.find((answer) => answer.criterionId === criterion.id)?.value ??
                    'No response'}
                </dd>
              </div>
            ))}
          </dl>
        </>
      ) : round.canEvaluate && !expired && rubric.data && own.data ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void action
              .run(async () => {
                setReceipt(
                  await api.post<EvaluationReceiptView>(`${base}/evaluation`, { id, answers }),
                );
              })
              .then((success) => {
                if (!success) own.reload();
              });
          }}
        >
          <p>
            Your feedback is visible to authorized staff. You can submit once for this presentation;
            saved responses cannot be edited.
          </p>
          <fieldset disabled={action.busy}>
            {rubric.data.definition.criteria.map((criterion) => (
              <Field
                key={criterion.id}
                label={`${criterion.label}${criterion.required ? ' *' : ' (optional)'}`}
              >
                {criterion.type === 'rating' ? (
                  <select
                    required={criterion.required}
                    value={values[criterion.id] ?? ''}
                    onChange={(event) =>
                      setValues((previous) => ({
                        ...previous,
                        [criterion.id]: event.target.value === '' ? '' : Number(event.target.value),
                      }))
                    }
                  >
                    <option value="">Choose a rating</option>
                    {Array.from(
                      { length: criterion.max - criterion.min + 1 },
                      (_, index) => criterion.min + index,
                    ).map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                ) : (
                  <textarea
                    required={criterion.required}
                    maxLength={criterion.maxLength}
                    rows={4}
                    value={values[criterion.id] ?? ''}
                    onChange={(event) =>
                      setValues((previous) => ({ ...previous, [criterion.id]: event.target.value }))
                    }
                  />
                )}
              </Field>
            ))}
            <button>Submit evaluation</button>
          </fieldset>
          <Notice error={action.error} />
        </form>
      ) : (
        !own.loading &&
        !rubric.loading && (
          <Empty>
            {round.status === 'presenting'
              ? 'Feedback opens after the presentation.'
              : round.status === 'evaluating' && !expired
                ? 'You are not eligible to evaluate this presentation. Presenting teams cannot evaluate themselves.'
                : 'The evaluation window is closed.'}
          </Empty>
        )
      )}
    </section>
  );
}

export function ResultsPanel({ sessionId, roundId }: { sessionId: string; roundId: string }) {
  const { api } = useWorkspace();
  const [cursor, setCursor] = useState<string>();
  const base = `sessions/${sessionId}/rounds/${roundId}/results`;
  const results = useData(
    (signal) => api.get<ResultsView>(`${base}?limit=50${cursor ? `&after=${cursor}` : ''}`, signal),
    [api, base, cursor],
  );
  return (
    <section className="card">
      <div className="section-heading">
        <h3>Staff results</h3>
        <div className="button-row">
          <button className="secondary" onClick={results.reload}>
            Refresh results
          </button>
          <a className="button secondary" href={`${api.base}/${base}.csv`} download>
            Download CSV
          </a>
        </div>
      </div>
      <LoadState {...results} retry={results.reload} />
      {results.data && (
        <>
          <p className="muted">
            {results.data.rubric.definition.title} · Frozen version {results.data.rubric.version}
          </p>
          <div className="metric-grid">
            <div>
              <strong>
                {results.data.counts.submitted} / {results.data.counts.eligible}
              </strong>
              <span>Responses received</span>
            </div>
            <div>
              <strong>
                {results.data.averageScorePercent === null
                  ? '—'
                  : `${results.data.averageScorePercent.toFixed(2)}%`}
              </strong>
              <span>Mean weighted score</span>
            </div>
            <div>
              <strong>{results.data.counts.pending}</strong>
              <span>Responses pending</span>
            </div>
          </div>
          <div className="table-scroll">
            <table className="results-table">
              <thead>
                <tr>
                  <th>Criterion</th>
                  <th>Answered</th>
                  <th>Average rating</th>
                </tr>
              </thead>
              <tbody>
                {results.data.criteria.map((criterion) => (
                  <tr key={criterion.id}>
                    <th>{criterion.label}</th>
                    <td>{criterion.answered}</td>
                    <td>
                      {criterion.type === 'rating' && criterion.average !== null
                        ? `${criterion.average} / ${criterion.max}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h4>Private responses</h4>
          {results.data.responses.length === 0 && (
            <Empty>No evaluations have been submitted yet.</Empty>
          )}
          {results.data.responses.map((response) => (
            <details className="response-card" key={response.id}>
              <summary>
                {response.displayName} ·{' '}
                {response.scorePercent === null
                  ? 'No score'
                  : `${response.scorePercent.toFixed(2)}%`}
              </summary>
              <p className="muted">{new Date(response.submittedAt).toLocaleString()}</p>
              <dl className="answers-list">
                {results.data!.rubric.definition.criteria.map((criterion) => (
                  <div key={criterion.id}>
                    <dt>{criterion.label}</dt>
                    <dd>
                      {response.answers.find((answer) => answer.criterionId === criterion.id)
                        ?.value ?? 'No response'}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          ))}
          <div className="button-row">
            {cursor && (
              <button className="secondary" onClick={() => setCursor(undefined)}>
                First responses page
              </button>
            )}
            {results.data.nextCursor && (
              <button className="secondary" onClick={() => setCursor(results.data!.nextCursor!)}>
                Next responses page
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
