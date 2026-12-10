BEGIN;
CREATE TABLE IF NOT EXISTS moviedetect.membership_controls (
  membership_id TEXT PRIMARY KEY REFERENCES moviedetect.memberships(id) ON DELETE CASCADE,
  manual_reference TEXT,
  replaced_at TEXT
);
ALTER TABLE moviedetect.membership_controls ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON moviedetect.membership_controls TO moviedetect_app;
DROP POLICY IF EXISTS backend_membership_controls ON moviedetect.membership_controls;
CREATE POLICY backend_membership_controls ON moviedetect.membership_controls TO moviedetect_app USING (true) WITH CHECK (true);
COMMIT;
