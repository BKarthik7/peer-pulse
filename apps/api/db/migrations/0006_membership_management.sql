CREATE TABLE pulse.audit_events (
  tenant_id uuid NOT NULL REFERENCES pulse.tenants(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id uuid,
  subject_id uuid,
  event text NOT NULL,
  trace_id text CHECK (trace_id IS NULL OR trace_id ~ '^[a-f0-9]{32}$'),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX audit_events_time ON pulse.audit_events(tenant_id, created_at DESC);
ALTER TABLE pulse.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_event_tenant ON pulse.audit_events
  USING (tenant_id = pulse.current_tenant())
  WITH CHECK (tenant_id = pulse.current_tenant());
GRANT SELECT, INSERT ON pulse.audit_events TO peerpulse_app;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='peerpulse_identity_provisioner') THEN
    CREATE ROLE peerpulse_identity_provisioner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE, CREATE ON SCHEMA pulse TO peerpulse_identity_provisioner;
GRANT EXECUTE ON FUNCTION pulse.current_tenant() TO peerpulse_identity_provisioner;
GRANT SELECT ON pulse.tenants, pulse.memberships, pulse.identities TO peerpulse_identity_provisioner;
GRANT INSERT ON pulse.identities, pulse.memberships TO peerpulse_identity_provisioner;
GRANT UPDATE(subject) ON pulse.identities TO peerpulse_identity_provisioner;

CREATE POLICY identity_provisioning ON pulse.identities TO peerpulse_identity_provisioner
  USING (true) WITH CHECK (true);

CREATE FUNCTION pulse.provision_member(actor uuid, provider_subject text, person_name text, assigned_role pulse.tenant_role)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pulse
AS $$
DECLARE
  institution uuid := pulse.current_tenant();
  actor_role pulse.tenant_role;
  provider_issuer text;
  person uuid;
BEGIN
  IF institution IS NULL THEN RAISE EXCEPTION 'Tenant context required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('membership:' || institution::text));
  SELECT role INTO actor_role FROM pulse.memberships
    WHERE tenant_id=institution AND user_id=actor AND active;
  IF actor_role IS NULL OR actor_role NOT IN ('admin','lab_instructor') THEN
    RAISE EXCEPTION 'Staff membership required' USING ERRCODE='42501';
  END IF;
  IF actor_role='lab_instructor' AND assigned_role NOT IN ('teacher','peer') THEN
    RAISE EXCEPTION 'Role assignment forbidden' USING ERRCODE='42501';
  END IF;
  SELECT oidc_issuer INTO provider_issuer FROM pulse.tenants WHERE id=institution AND enabled;
  IF provider_issuer IS NULL THEN RAISE EXCEPTION 'Institution unavailable' USING ERRCODE='42501'; END IF;
  IF length(btrim(provider_subject)) NOT BETWEEN 1 AND 255 OR length(btrim(person_name)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid identity fields' USING ERRCODE='22023';
  END IF;
  INSERT INTO pulse.identities(issuer,subject,display_name)
    VALUES(provider_issuer,provider_subject,person_name)
    ON CONFLICT (issuer,subject) DO UPDATE SET subject=EXCLUDED.subject
    RETURNING id INTO person;
  INSERT INTO pulse.memberships(tenant_id,user_id,role)
    VALUES(institution,person,assigned_role)
    ON CONFLICT (tenant_id,user_id) DO NOTHING;
  RETURN person;
END $$;

ALTER FUNCTION pulse.provision_member(uuid,text,text,pulse.tenant_role) OWNER TO peerpulse_identity_provisioner;
REVOKE CREATE ON SCHEMA pulse FROM peerpulse_identity_provisioner;
REVOKE ALL ON FUNCTION pulse.provision_member(uuid,text,text,pulse.tenant_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pulse.provision_member(uuid,text,text,pulse.tenant_role) TO peerpulse_app;
