CREATE TABLE pulse.projects (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  max_team_size integer NOT NULL CHECK (max_team_size BETWEEN 1 AND 500),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,id,class_id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES pulse.classes(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,created_by) REFERENCES pulse.memberships(tenant_id,user_id)
);

CREATE TABLE pulse.teams (
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  creation_hash text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,project_id,id),
  UNIQUE (tenant_id,project_id,name),
  FOREIGN KEY (tenant_id,project_id) REFERENCES pulse.projects(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,created_by) REFERENCES pulse.memberships(tenant_id,user_id)
);

CREATE TABLE pulse.team_members (
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  class_id uuid NOT NULL,
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,project_id,user_id),
  FOREIGN KEY (tenant_id,project_id,team_id) REFERENCES pulse.teams(tenant_id,project_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,project_id,class_id) REFERENCES pulse.projects(tenant_id,id,class_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,class_id,user_id) REFERENCES pulse.class_enrollments(tenant_id,class_id,user_id) ON DELETE CASCADE
);
CREATE INDEX team_members_team ON pulse.team_members(tenant_id,project_id,team_id);

ALTER TABLE pulse.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.projects FORCE ROW LEVEL SECURITY;
CREATE POLICY project_tenant ON pulse.projects USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.teams FORCE ROW LEVEL SECURITY;
CREATE POLICY team_tenant ON pulse.teams USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
ALTER TABLE pulse.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE pulse.team_members FORCE ROW LEVEL SECURITY;
CREATE POLICY team_member_tenant ON pulse.team_members USING (tenant_id=pulse.current_tenant()) WITH CHECK (tenant_id=pulse.current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON pulse.projects, pulse.teams, pulse.team_members TO peerpulse_app;
