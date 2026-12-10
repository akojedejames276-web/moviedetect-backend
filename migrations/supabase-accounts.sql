BEGIN;
CREATE TABLE IF NOT EXISTS moviedetect.supabase_accounts (
  uid UUID PRIMARY KEY,
  user_id INTEGER UNIQUE NOT NULL REFERENCES moviedetect.users(id) ON DELETE CASCADE
);
ALTER TABLE moviedetect.supabase_accounts ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON moviedetect.supabase_accounts TO moviedetect_app;
DROP POLICY IF EXISTS backend_supabase_accounts ON moviedetect.supabase_accounts;
CREATE POLICY backend_supabase_accounts ON moviedetect.supabase_accounts TO moviedetect_app USING (true) WITH CHECK (true);
COMMIT;
