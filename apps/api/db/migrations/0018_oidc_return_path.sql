ALTER TABLE pulse.oidc_flows ADD COLUMN return_path text CHECK (return_path IS NULL OR length(return_path) BETWEEN 1 AND 200);
