CREATE FUNCTION pulse.current_tenant() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('pulse.tenant_id', true), '')::uuid $$;

REVOKE ALL ON FUNCTION pulse.current_tenant() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pulse.current_tenant() TO peerpulse_app;

ALTER TABLE pulse.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_tenant ON pulse.memberships
  USING (tenant_id = pulse.current_tenant())
  WITH CHECK (tenant_id = pulse.current_tenant());

ALTER TABLE pulse.identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.identities FORCE ROW LEVEL SECURITY;
CREATE POLICY identity_membership ON pulse.identities FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM pulse.memberships m
    WHERE m.user_id = identities.id AND m.tenant_id = pulse.current_tenant()
  ));

ALTER TABLE pulse.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_discovery ON pulse.tenants FOR SELECT
  USING (enabled OR id = pulse.current_tenant());
CREATE POLICY tenant_update ON pulse.tenants FOR UPDATE
  USING (id = pulse.current_tenant())
  WITH CHECK (id = pulse.current_tenant());

GRANT INSERT, UPDATE, DELETE ON pulse.memberships TO peerpulse_app;
GRANT UPDATE(name, oidc_issuer, oidc_client_id, enabled) ON pulse.tenants TO peerpulse_app;
