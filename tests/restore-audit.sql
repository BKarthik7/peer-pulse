\set ON_ERROR_STOP on
DO $$
DECLARE
  role_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='peerpulse_runtime'
    AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreaterole
    AND NOT rolcreatedb AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'Restored runtime role has unsafe attributes';
  END IF;
  FOREACH role_name IN ARRAY ARRAY['peerpulse_owner','keycloak','peerpulse_identity_provisioner','peerpulse_worker_registry'] LOOP
    IF pg_has_role('peerpulse_runtime', role_name, 'MEMBER') THEN
      RAISE EXCEPTION 'Runtime role can assume a privileged restored role';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='pulse' AND p.prosecdef) <> 2
    OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      JOIN pg_roles r ON r.oid=p.proowner WHERE n.nspname='pulse' AND p.prosecdef
      AND (r.rolsuper OR r.rolbypassrls OR r.rolcanlogin OR r.rolname NOT IN ('peerpulse_identity_provisioner','peerpulse_worker_registry'))) THEN
    RAISE EXCEPTION 'Restored definer function ownership is unsafe';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='pulse' AND c.relkind='r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity)) THEN
    RAISE EXCEPTION 'Restored tenant tables are missing forced row security';
  END IF;
  IF has_database_privilege('peerpulse_runtime','keycloak','CONNECT') THEN
    RAISE EXCEPTION 'Runtime role can connect to identity storage';
  END IF;
END $$;

-- Recovery must never reactivate a session revoked after the backup was taken.
BEGIN;
UPDATE pulse.login_sessions SET revoked_at=coalesce(revoked_at,clock_timestamp());
DELETE FROM pulse.oidc_flows;
DELETE FROM pulse.stage_slots;
UPDATE pulse.media_connections SET revoked_at=coalesce(revoked_at,clock_timestamp()),connected=false,screen_requested=false;
COMMIT;

CREATE TEMP TABLE restore_expected AS
  SELECT t.id,
    (SELECT count(*) FROM pulse.classes c WHERE c.tenant_id=t.id) AS classes,
    (SELECT count(*) FROM pulse.memberships m WHERE m.tenant_id=t.id) AS memberships,
    (SELECT count(*) FROM pulse.evaluation_submissions e WHERE e.tenant_id=t.id) AS evaluations
  FROM pulse.tenants t;
GRANT SELECT ON restore_expected TO peerpulse_app;
SET SESSION AUTHORIZATION peerpulse_runtime;
SET ROLE peerpulse_app;
DO $$
DECLARE institution uuid; expected record;
BEGIN
  IF EXISTS (SELECT 1 FROM pulse.classes) OR EXISTS (SELECT 1 FROM pulse.evaluation_submissions) THEN
    RAISE EXCEPTION 'Missing tenant context leaked restored academic data';
  END IF;
  FOR institution IN SELECT pulse.work_tenant_ids() LOOP
    PERFORM set_config('pulse.tenant_id',institution::text,true);
    SELECT * INTO STRICT expected FROM pg_temp.restore_expected WHERE id=institution;
    IF (SELECT count(*) FROM pulse.classes)<>expected.classes
      OR (SELECT count(*) FROM pulse.memberships)<>expected.memberships
      OR (SELECT count(*) FROM pulse.evaluation_submissions)<>expected.evaluations THEN
      RAISE EXCEPTION 'Restored runtime cannot read the complete authorized tenant data';
    END IF;
    IF EXISTS (SELECT 1 FROM pulse.classes WHERE tenant_id<>institution)
      OR EXISTS (SELECT 1 FROM pulse.evaluation_submissions WHERE tenant_id<>institution)
      OR EXISTS (SELECT 1 FROM pulse.memberships WHERE tenant_id<>institution) THEN
      RAISE EXCEPTION 'Tenant isolation failed after restore';
    END IF;
    IF EXISTS (SELECT 1 FROM pulse.login_sessions WHERE revoked_at IS NULL)
      OR EXISTS (SELECT 1 FROM pulse.oidc_flows)
      OR EXISTS (SELECT 1 FROM pulse.media_connections WHERE revoked_at IS NULL OR connected OR screen_requested)
      OR EXISTS (SELECT 1 FROM pulse.stage_slots) THEN
      RAISE EXCEPTION 'Restored authentication or publishing state is still active';
    END IF;
  END LOOP;
END $$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
DROP TABLE restore_expected;
