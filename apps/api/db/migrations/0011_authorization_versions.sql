ALTER TABLE pulse.memberships ADD COLUMN authorization_version integer NOT NULL DEFAULT 0 CHECK (authorization_version>=0);
