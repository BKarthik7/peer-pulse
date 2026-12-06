ALTER TABLE pulse.media_connections ADD COLUMN screen_requested boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX one_screen_request ON pulse.media_connections(tenant_id,session_id) WHERE screen_requested;
