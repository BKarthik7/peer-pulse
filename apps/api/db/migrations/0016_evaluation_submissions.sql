ALTER TABLE pulse.presentation_rounds ADD CONSTRAINT round_frozen_rubric UNIQUE (tenant_id,id,rubric_version_id);
CREATE TABLE pulse.evaluation_submissions (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  round_id uuid NOT NULL,
  user_id uuid NOT NULL,
  rubric_version_id uuid NOT NULL,
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers)='array'),
  answer_hash text NOT NULL CHECK (answer_hash ~ '^[a-f0-9]{64}$'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,round_id,user_id),
  FOREIGN KEY (tenant_id,round_id,rubric_version_id) REFERENCES pulse.presentation_rounds(tenant_id,id,rubric_version_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,user_id) REFERENCES pulse.memberships(tenant_id,user_id)
);
ALTER TABLE pulse.evaluation_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.evaluation_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY evaluation_tenant ON pulse.evaluation_submissions USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT,INSERT ON pulse.evaluation_submissions TO peerpulse_app;
