CREATE TABLE pulse.rubric_versions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  project_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition)='object'),
  definition_hash text NOT NULL CHECK (definition_hash ~ '^[a-f0-9]{64}$'),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,project_id,version),
  UNIQUE (tenant_id,id,project_id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES pulse.projects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,created_by) REFERENCES pulse.memberships(tenant_id,user_id)
);
CREATE TABLE pulse.project_rubrics (
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  rubric_version_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,project_id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES pulse.projects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,rubric_version_id,project_id) REFERENCES pulse.rubric_versions(tenant_id,id,project_id) DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE pulse.rubric_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.rubric_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY rubric_tenant ON pulse.rubric_versions USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.project_rubrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.project_rubrics FORCE ROW LEVEL SECURITY;
CREATE POLICY project_rubric_tenant ON pulse.project_rubrics USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT,INSERT ON pulse.rubric_versions TO peerpulse_app;
GRANT SELECT,INSERT,UPDATE ON pulse.project_rubrics TO peerpulse_app;

-- Nullable only for pre-rubric rounds; new starts require a configured version.
ALTER TABLE pulse.presentation_rounds ADD COLUMN rubric_version_id uuid;
ALTER TABLE pulse.presentation_rounds ADD CONSTRAINT round_rubric_project
  FOREIGN KEY (tenant_id,rubric_version_id,project_id) REFERENCES pulse.rubric_versions(tenant_id,id,project_id) DEFERRABLE INITIALLY DEFERRED;
CREATE FUNCTION pulse.freeze_round_rubric() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pulse AS $$
BEGIN
  IF OLD.rubric_version_id IS NOT NULL AND NEW.rubric_version_id IS DISTINCT FROM OLD.rubric_version_id THEN
    RAISE EXCEPTION 'Round rubric is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freeze_round_rubric BEFORE UPDATE OF rubric_version_id ON pulse.presentation_rounds FOR EACH ROW EXECUTE FUNCTION pulse.freeze_round_rubric();
