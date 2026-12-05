CREATE TABLE pulse.login_sessions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '8 hours',
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES pulse.memberships(tenant_id, user_id) ON DELETE CASCADE
);
CREATE INDEX login_sessions_user ON pulse.login_sessions(tenant_id, user_id);

ALTER TABLE pulse.login_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.login_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY login_session_tenant ON pulse.login_sessions
  USING (tenant_id = pulse.current_tenant())
  WITH CHECK (tenant_id = pulse.current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON pulse.login_sessions TO peerpulse_app;
