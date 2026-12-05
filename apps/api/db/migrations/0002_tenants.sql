CREATE TYPE pulse.tenant_role AS ENUM ('admin', 'lab_instructor', 'teacher', 'peer');

CREATE TABLE pulse.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  oidc_issuer text NOT NULL,
  oidc_client_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pulse.identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX identity_issuer_subject ON pulse.identities(issuer, subject);

CREATE TABLE pulse.memberships (
  tenant_id uuid NOT NULL REFERENCES pulse.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES pulse.identities(id) ON DELETE CASCADE,
  role pulse.tenant_role NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

GRANT SELECT ON pulse.tenants, pulse.identities, pulse.memberships TO peerpulse_app;
