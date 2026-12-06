ALTER TABLE pulse.media_connections ADD CONSTRAINT media_connection_session UNIQUE (tenant_id,id,session_id);
CREATE TABLE pulse.stage_slots (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  slot integer NOT NULL CHECK (slot BETWEEN 1 AND 12),
  connection_id uuid NOT NULL,
  lease_id uuid NOT NULL DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL,
  camera_requested boolean NOT NULL DEFAULT false,
  granted_by uuid NOT NULL,
  PRIMARY KEY (tenant_id,session_id,slot),
  UNIQUE (tenant_id,connection_id),
  FOREIGN KEY (tenant_id,connection_id,session_id) REFERENCES pulse.media_connections(tenant_id,id,session_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,granted_by) REFERENCES pulse.memberships(tenant_id,user_id)
);
CREATE INDEX stage_expiry ON pulse.stage_slots(tenant_id,expires_at);
ALTER TABLE pulse.stage_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.stage_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY stage_tenant ON pulse.stage_slots USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT,INSERT,UPDATE,DELETE ON pulse.stage_slots TO peerpulse_app;

INSERT INTO pulse.stage_slots(tenant_id,session_id,slot,connection_id,expires_at,granted_by)
SELECT tenant_id,session_id,1,id,clock_timestamp()+interval '20 seconds',user_id FROM pulse.media_connections WHERE screen_requested;
