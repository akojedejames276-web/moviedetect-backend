CREATE TABLE IF NOT EXISTS moviedetect.playback_agreements (
  user_id INTEGER NOT NULL REFERENCES moviedetect.users(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  PRIMARY KEY (user_id,version)
);
ALTER TABLE moviedetect.playback_agreements ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON moviedetect.playback_agreements TO moviedetect_app;
DROP POLICY IF EXISTS backend_playback_agreements ON moviedetect.playback_agreements;
CREATE POLICY backend_playback_agreements ON moviedetect.playback_agreements TO moviedetect_app USING (true) WITH CHECK (true);
