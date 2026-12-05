CREATE TABLE pulse.classes (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  term text NOT NULL CHECK (length(term) BETWEEN 1 AND 80),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,created_by) REFERENCES pulse.memberships(tenant_id,user_id)
);

CREATE TABLE pulse.class_teachers (
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,class_id,user_id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES pulse.classes(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,user_id) REFERENCES pulse.memberships(tenant_id,user_id)
);
CREATE INDEX class_teachers_user ON pulse.class_teachers(tenant_id,user_id);

CREATE TABLE pulse.class_enrollments (
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  user_id uuid NOT NULL,
  student_reference text,
  PRIMARY KEY (tenant_id,class_id,user_id),
  UNIQUE (tenant_id,class_id,student_reference),
  FOREIGN KEY (tenant_id,class_id) REFERENCES pulse.classes(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,user_id) REFERENCES pulse.memberships(tenant_id,user_id)
);
CREATE INDEX class_enrollments_user ON pulse.class_enrollments(tenant_id,user_id);

ALTER TABLE pulse.classes ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.classes FORCE ROW LEVEL SECURITY;
CREATE POLICY class_tenant ON pulse.classes USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.class_teachers ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.class_teachers FORCE ROW LEVEL SECURITY;
CREATE POLICY class_teacher_tenant ON pulse.class_teachers USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.class_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.class_enrollments FORCE ROW LEVEL SECURITY;
CREATE POLICY class_enrollment_tenant ON pulse.class_enrollments USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON pulse.classes, pulse.class_teachers, pulse.class_enrollments TO peerpulse_app;
