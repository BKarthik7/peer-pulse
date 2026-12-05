CREATE TABLE pulse.oidc_flows (
  tenant_id uuid NOT NULL REFERENCES pulse.tenants(id) ON DELETE CASCADE,
  state_hash text NOT NULL,
  browser_hash text NOT NULL,
  code_verifier text NOT NULL,
  nonce text NOT NULL,
  issuer text NOT NULL,
  client_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, state_hash)
);

ALTER TABLE pulse.oidc_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.oidc_flows FORCE ROW LEVEL SECURITY;
CREATE POLICY oidc_flow_tenant ON pulse.oidc_flows
  USING (tenant_id = pulse.current_tenant())
  WITH CHECK (tenant_id = pulse.current_tenant());
GRANT SELECT, INSERT, DELETE ON pulse.oidc_flows TO peerpulse_app;
