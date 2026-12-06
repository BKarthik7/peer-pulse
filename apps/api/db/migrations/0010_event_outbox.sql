CREATE TABLE pulse.event_outbox (
  tenant_id uuid NOT NULL REFERENCES pulse.tenants(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  aggregate_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>=0),
  event_type text NOT NULL,
  trace_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
  lease_token uuid,
  leased_until timestamptz,
  delivered_at timestamptz,
  error_fingerprint text,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,aggregate_id,revision,event_type),
  CHECK ((lease_token IS NULL)=(leased_until IS NULL))
);
CREATE INDEX outbox_pending ON pulse.event_outbox(tenant_id,available_at,created_at,id) WHERE delivered_at IS NULL;
ALTER TABLE pulse.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY outbox_tenant ON pulse.event_outbox USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT,INSERT,UPDATE,DELETE ON pulse.event_outbox TO peerpulse_app;
