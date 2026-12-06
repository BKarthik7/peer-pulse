CREATE TABLE pulse.media_connections (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  session_id uuid NOT NULL,
  login_session_id uuid NOT NULL,
  user_id uuid NOT NULL,
  authorization_version integer NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  participant_sid text,
  room_sid text,
  connected boolean NOT NULL DEFAULT false,
  last_event_at timestamptz,
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES pulse.meeting_sessions(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,login_session_id) REFERENCES pulse.login_sessions(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,user_id) REFERENCES pulse.memberships(tenant_id,user_id)
);
CREATE INDEX media_session ON pulse.media_connections(tenant_id,session_id);
CREATE INDEX media_current ON pulse.media_connections(tenant_id,issued_at) WHERE revoked_at IS NULL OR connected;

CREATE TABLE pulse.media_webhook_receipts (
  tenant_id uuid NOT NULL REFERENCES pulse.tenants(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  body_hash text NOT NULL,
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,event_id)
);

CREATE TABLE pulse.media_removals (
  tenant_id uuid NOT NULL REFERENCES pulse.tenants(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  identity text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,session_id,identity)
);

ALTER TABLE pulse.media_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.media_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY media_connection_tenant ON pulse.media_connections USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.media_webhook_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.media_webhook_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY media_receipt_tenant ON pulse.media_webhook_receipts USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.media_removals ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.media_removals FORCE ROW LEVEL SECURITY;
CREATE POLICY media_removal_tenant ON pulse.media_removals USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT,INSERT,UPDATE,DELETE ON pulse.media_connections,pulse.media_webhook_receipts,pulse.media_removals TO peerpulse_app;

-- Workers need identifiers of disabled institutions to deliver revocation and cleanup.
-- This definer role can read only registry IDs, with no access to academic data.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='peerpulse_worker_registry') THEN
    CREATE ROLE peerpulse_worker_registry NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE,CREATE ON SCHEMA pulse TO peerpulse_worker_registry;
GRANT SELECT(id) ON pulse.tenants TO peerpulse_worker_registry;
GRANT EXECUTE ON FUNCTION pulse.current_tenant() TO peerpulse_worker_registry;
CREATE POLICY tenant_worker_registry ON pulse.tenants FOR SELECT TO peerpulse_worker_registry USING (true);
CREATE FUNCTION pulse.work_tenant_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pulse AS $$ SELECT id FROM pulse.tenants ORDER BY id $$;
ALTER FUNCTION pulse.work_tenant_ids() OWNER TO peerpulse_worker_registry;
REVOKE CREATE ON SCHEMA pulse FROM peerpulse_worker_registry;
REVOKE ALL ON FUNCTION pulse.work_tenant_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pulse.work_tenant_ids() TO peerpulse_app;
