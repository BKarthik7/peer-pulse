import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { MeetingSnapshotView, PresenceView, TeamView } from '@peer-pulse/contracts';
import { useWorkspace } from './workspace-context';
import { useAction, useCreationId, useData } from './hooks';
import { Empty, Field, Heading, LoadState, Notice } from './ui';
import { LiveSessionClient } from './live-session-client';
import { ApiRequestError } from './api-request-error';
import { EvaluationPanel, ResultsPanel } from './evaluation-panel';
import { RouteLink } from './routes';
const LiveRoom = lazy(() => import('./live-room').then((module) => ({ default: module.LiveRoom })));

export function SessionPage({ sessionId }: { sessionId: string }) {
  const { api } = useWorkspace();
  const initial = useData(
    (signal) => api.get<MeetingSnapshotView>(`sessions/${sessionId}`, signal),
    [api, sessionId],
  );
  return (
    <>
      <LoadState {...initial} retry={initial.reload} />
      {initial.data && <SessionWorkspace key={sessionId} initial={initial.data} />}
    </>
  );
}

function SessionWorkspace({ initial }: { initial: MeetingSnapshotView }) {
  const { api, institution, login } = useWorkspace();
  const [snapshot, setSnapshot] = useState(initial);
  const [presence, setPresence] = useState<PresenceView>();
  const [connection, setConnection] = useState('connecting');
  const [accessEnded, setAccessEnded] = useState(false);
  const [liveError, setLiveError] = useState('');
  const [copied, setCopied] = useState(false);
  const client = useRef<LiveSessionClient | undefined>(undefined);
  const clockOffset = useRef(Date.parse(initial.serverTime) - Date.now());
  const teams = useData(
    (signal) => api.get<TeamView[]>(`projects/${initial.projectId}/teams`, signal),
    [api, initial.projectId],
  );
  const [teamId, setTeamId] = useState('');
  const [presentationSeconds, setPresentation] = useState(300);
  const [evaluationSeconds, setEvaluation] = useState(120);
  const action = useAction();
  const queueBody = { teamId, presentationSeconds, evaluationSeconds };
  const queueId = useCreationId(queueBody);
  const apply = (value: MeetingSnapshotView) => {
    clockOffset.current = Date.parse(value.serverTime) - Date.now();
    setSnapshot((previous) => (value.revision >= previous.revision ? value : previous));
  };
  useEffect(() => {
    apply(initial);
  }, [initial]);
  useEffect(() => {
    let mounted = true;
    const live = new LiveSessionClient(
      {
        url: location.origin,
        tenantId: institution.id,
        sessionId: initial.id,
        csrfToken: login.csrfToken,
      },
      {
        snapshot: (value) => {
          setLiveError('');
          apply(value);
        },
        presence: setPresence,
        connection: setConnection,
        ended: () => {
          setAccessEnded(true);
          setLiveError(
            'Your access to this session ended. Return to your classes or sign in again.',
          );
        },
        error: (failure) =>
          setLiveError(
            `${failure.message}${failure.errorId ? ` Reference: ${failure.errorId}` : ''}`,
          ),
      },
    );
    client.current = live;
    queueMicrotask(() => {
      if (mounted) live.connect();
    });
    return () => {
      mounted = false;
      live.close();
      client.current = undefined;
    };
  }, [institution.id, initial.id, login.csrfToken]);
  const host = login.principal.role !== 'peer';
  const active = snapshot.rounds.find((round) =>
    ['presenting', 'evaluating'].includes(round.status),
  );
  const feedbackRound =
    active ?? [...snapshot.rounds].reverse().find((round) => round.rubricVersionId);
  const firstQueued = snapshot.rounds.find((round) => round.status === 'queued');
  const deadline =
    active?.status === 'evaluating' ? active.evaluationDeadline : active?.presentationDeadline;
  const [resultRoundId, setResultRoundId] = useState('');
  useEffect(() => {
    if (!resultRoundId && feedbackRound) setResultRoundId(feedbackRound.id);
  }, [feedbackRound?.id, resultRoundId]);
  const command = (actionName: string, roundId?: string) => {
    void action.run(async () => {
      const path = `sessions/${snapshot.id}/${roundId ? `rounds/${roundId}/` : ''}commands`;
      let current = snapshot;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          apply(
            await api.post<MeetingSnapshotView>(path, {
              action: actionName,
              expectedRevision: current.revision,
            }),
          );
          return;
        } catch (error) {
          if (!(error instanceof ApiRequestError) || error.code !== 'REVISION_CONFLICT')
            throw error;
          current = await api.get<MeetingSnapshotView>(`sessions/${snapshot.id}`);
          apply(current);
          // Non-phase revisions can be retried; changed meeting phases need review.
          const phasesUnchanged = roundId
            ? current.rounds.find((round) => round.id === roundId)?.status ===
              snapshot.rounds.find((round) => round.id === roundId)?.status
            : JSON.stringify(current.rounds.map((round) => [round.id, round.status])) ===
              JSON.stringify(snapshot.rounds.map((round) => [round.id, round.status]));
          if (attempt > 0 || current.status !== snapshot.status || !phasesUnchanged) throw error;
        }
      }
    });
  };
  return (
    <>
      <RouteLink className="text-link" href={`/t/${encodeURIComponent(institution.slug)}/projects/${snapshot.projectId}`}>
        ← Project sessions
      </RouteLink>
      <Heading title={snapshot.title}>
        <span className={`pill ${snapshot.status}`}>{snapshot.status}</span>
      </Heading>
      <div className="session-meta">
        <span role="status">Live updates: {connection}</span>
        <span>{presence?.participants ?? '—'} participants</span>
        <button className="text-button" onClick={() => client.current?.connect()}>
          Reconnect updates
        </button>
        <button
          className="text-button"
          onClick={() => {
            void action.run(async () => {
              await navigator.clipboard.writeText(location.href);
              setCopied(true);
            });
          }}
        >
          Copy session link
        </button>
      </div>
      {copied && <Notice>Session link copied.</Notice>}
      <Notice error={liveError || action.error} />
      {accessEnded ? (
        <Empty>Refresh this page after checking your institution access.</Empty>
      ) : (
        <>
          <div className="session-status card">
            <div>
              <p className="eyebrow">
                {active
                  ? `Round ${active.position} · ${active.status === 'presenting' ? 'Presenting' : 'Peer evaluation'}`
                  : snapshot.status === 'lobby'
                    ? 'Lobby'
                    : snapshot.status === 'live' ? 'Live session' : 'Session status'}
              </p>
              <h3>
                {active
                  ? (teams.data?.find((team) => team.id === active.teamId)?.name ??
                    'Presentation team')
                  : snapshot.status === 'closed'
                    ? 'Session completed'
                    : snapshot.status === 'live'
                      ? 'Waiting for the next presentation'
                      : snapshot.status === 'lobby' ? 'Lobby open' : 'Session setup'}
              </h3>
              <p className="muted session-guidance">
                {active?.status === 'presenting'
                  ? 'The presentation is in progress.'
                  : active?.status === 'evaluating'
                    ? 'Peer feedback is open until the timer ends.'
                    : snapshot.status === 'live' && firstQueued
                      ? `Next: ${teams.data?.find((team) => team.id === firstQueued.teamId)?.name ?? 'Queued team'}`
                      : snapshot.status === 'live'
                        ? 'The host can queue a presentation.'
                        : snapshot.status === 'lobby'
                          ? 'Participants can join the stage before the session starts.'
                          : snapshot.status === 'closed'
                            ? 'Results remain available below.'
                            : 'Queue presentations, then open the lobby.'}
              </p>
            </div>
            {deadline && <Countdown deadline={deadline} clockOffset={clockOffset.current} />}
          </div>
          {['lobby', 'live'].includes(snapshot.status) && (
            <Suspense fallback={<p role="status">Preparing session media…</p>}>
              <LiveRoom
                sessionId={snapshot.id}
                live={snapshot.status === 'live'}
                eligible={host || !!active?.presenterIds.includes(login.principal.userId)}
                host={host}
              />
            </Suspense>
          )}
          {!host && feedbackRound && (
            <TimedEvaluation
              key={feedbackRound.id}
              sessionId={snapshot.id}
              round={feedbackRound}
              clockOffset={clockOffset.current}
            />
          )}
          {host && snapshot.status !== 'closed' && (
            <section className="card host-controls">
              <h3>Host controls</h3>
              <div className="button-row">
                {snapshot.status === 'draft' && (
                  <button disabled={action.busy} onClick={() => command('open_lobby')}>
                    Open lobby
                  </button>
                )}
                {snapshot.status === 'lobby' && (
                  <button disabled={action.busy} onClick={() => command('start_live')}>
                    Start live session
                  </button>
                )}
                <button className="danger" disabled={action.busy} onClick={() => command('close')}>
                  Close session
                </button>
              </div>
              <p className="muted">Closing ends the session and its active round.</p>
            </section>
          )}
          <section className="card">
            <h3>Presentation order</h3>
            <LoadState {...teams} retry={teams.reload} />
            {snapshot.rounds.length === 0 && <Empty>No presentations have been queued.</Empty>}
            <ol className="round-list">
              {snapshot.rounds.map((round) => (
                <li key={round.id}>
                  <div>
                    <strong>
                      {teams.data?.find((team) => team.id === round.teamId)?.name ??
                        `Round ${round.position}`}
                    </strong>
                    <span className="muted">
                      {round.presentationSeconds}s presentation · {round.evaluationSeconds}s
                      evaluation
                    </span>
                  </div>
                  <span className={`pill ${round.status}`}>{round.status}</span>
                  {host && snapshot.status === 'live' && (
                    <div className="button-row">
                      {round.status === 'queued' && (
                        <button
                          disabled={action.busy || !!active || firstQueued?.id !== round.id}
                          onClick={() => command('start', round.id)}
                        >
                          Start presentation
                        </button>
                      )}
                      {round.status === 'presenting' && (
                        <button
                          disabled={action.busy}
                          onClick={() => command('open_evaluation', round.id)}
                        >
                          Open evaluation
                        </button>
                      )}
                      {round.status === 'evaluating' && (
                        <button
                          disabled={action.busy}
                          onClick={() => command('complete', round.id)}
                        >
                          Complete round
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            {host && snapshot.status !== 'closed' && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void action.run(async () => {
                    apply(
                      await api.post<MeetingSnapshotView>(`sessions/${snapshot.id}/rounds`, {
                        id: queueId,
                        ...queueBody,
                        expectedRevision: snapshot.revision,
                      }),
                    );
                    setTeamId('');
                  });
                }}
              >
                <fieldset disabled={action.busy}>
                  <Field label="Team to present">
                    <select
                      required
                      value={teamId}
                      onChange={(event) => setTeamId(event.target.value)}
                    >
                      <option value="">Choose a team</option>
                      {teams.data?.map((team) => (
                        <option key={team.id} value={team.id}>
                          {team.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="form-grid">
                    <Field label="Presentation seconds">
                      <input
                        type="number"
                        required
                        min={30}
                        max={3600}
                        value={presentationSeconds}
                        onChange={(event) => setPresentation(Number(event.target.value))}
                      />
                    </Field>
                    <Field label="Evaluation seconds">
                      <input
                        type="number"
                        required
                        min={30}
                        max={1800}
                        value={evaluationSeconds}
                        onChange={(event) => setEvaluation(Number(event.target.value))}
                      />
                    </Field>
                  </div>
                  <button>Queue presentation</button>
                </fieldset>
              </form>
            )}
          </section>
          {host && snapshot.rounds.some((round) => round.rubricVersionId) && (
            <>
              <Field label="Results for presentation">
                <select
                  value={resultRoundId}
                  onChange={(event) => setResultRoundId(event.target.value)}
                >
                  {snapshot.rounds
                    .filter((round) => round.rubricVersionId)
                    .map((round) => (
                      <option key={round.id} value={round.id}>
                        Round {round.position} ·{' '}
                        {teams.data?.find((team) => team.id === round.teamId)?.name ?? 'Team'}
                      </option>
                    ))}
                </select>
              </Field>
              {resultRoundId && (
                <ResultsPanel key={resultRoundId} sessionId={snapshot.id} roundId={resultRoundId} />
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

function useRemaining(deadline: string | null | undefined, clockOffset: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!deadline) return;
    const target = Date.parse(deadline) - clockOffset;
    if (target <= Date.now()) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= target) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [deadline, clockOffset]);
  return deadline
    ? Math.max(0, Math.ceil((Date.parse(deadline) - now - clockOffset) / 1000))
    : null;
}

function Countdown({ deadline, clockOffset }: { deadline: string; clockOffset: number }) {
  const remaining = useRemaining(deadline, clockOffset) ?? 0;
  return (
    <div className="countdown" aria-label="Time remaining" role="timer">
      {Math.floor(remaining / 60).toString().padStart(2, '0')}:
      {(remaining % 60).toString().padStart(2, '0')}
    </div>
  );
}

function TimedEvaluation({
  sessionId,
  round,
  clockOffset,
}: {
  sessionId: string;
  round: MeetingSnapshotView['rounds'][number];
  clockOffset: number;
}) {
  const remaining = useRemaining(round.status === 'evaluating' ? round.evaluationDeadline : null, clockOffset);
  return (
    <EvaluationPanel
      sessionId={sessionId}
      round={round}
      expired={round.status === 'evaluating' && remaining === 0}
    />
  );
}
