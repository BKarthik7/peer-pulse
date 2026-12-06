CREATE TYPE pulse.meeting_status AS ENUM ('draft','lobby','live','closed');
CREATE TYPE pulse.round_status AS ENUM ('queued','presenting','evaluating','completed');

CREATE TABLE pulse.meeting_sessions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  status pulse.meeting_status NOT NULL DEFAULT 'draft',
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,id,project_id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES pulse.projects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,created_by) REFERENCES pulse.memberships(tenant_id,user_id),
  CHECK ((status='closed')=(closed_at IS NOT NULL))
);

CREATE TABLE pulse.presentation_rounds (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  session_id uuid NOT NULL,
  project_id uuid NOT NULL,
  team_id uuid NOT NULL,
  position integer NOT NULL CHECK (position>0),
  status pulse.round_status NOT NULL DEFAULT 'queued',
  presentation_seconds integer NOT NULL CHECK (presentation_seconds BETWEEN 30 AND 3600),
  evaluation_seconds integer NOT NULL CHECK (evaluation_seconds BETWEEN 30 AND 1800),
  started_at timestamptz,
  presentation_deadline timestamptz,
  evaluation_started_at timestamptz,
  evaluation_deadline timestamptz,
  completed_at timestamptz,
  presenter_ids jsonb NOT NULL DEFAULT '[]',
  eligible_peer_ids jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,session_id,position),
  FOREIGN KEY (tenant_id,session_id,project_id) REFERENCES pulse.meeting_sessions(tenant_id,id,project_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,project_id,team_id) REFERENCES pulse.teams(tenant_id,project_id,id) DEFERRABLE INITIALLY DEFERRED,
  CHECK (status='queued' OR (started_at IS NOT NULL AND presentation_deadline IS NOT NULL)),
  CHECK (status<>'evaluating' OR (evaluation_started_at IS NOT NULL AND evaluation_deadline IS NOT NULL)),
  CHECK ((status='completed')=(completed_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_active_round ON pulse.presentation_rounds(tenant_id,session_id) WHERE status IN ('presenting','evaluating');
CREATE INDEX meeting_project ON pulse.meeting_sessions(tenant_id,project_id,created_at);
CREATE INDEX round_presentation_deadline ON pulse.presentation_rounds(presentation_deadline) WHERE status='presenting';
CREATE INDEX round_evaluation_deadline ON pulse.presentation_rounds(evaluation_deadline) WHERE status='evaluating';

ALTER TABLE pulse.meeting_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.meeting_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY meeting_tenant ON pulse.meeting_sessions USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.presentation_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.presentation_rounds FORCE ROW LEVEL SECURITY;
CREATE POLICY round_tenant ON pulse.presentation_rounds USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON pulse.meeting_sessions,pulse.presentation_rounds TO peerpulse_app;
