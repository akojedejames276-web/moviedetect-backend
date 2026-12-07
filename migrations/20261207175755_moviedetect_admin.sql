SET LOCAL search_path TO moviedetect;

CREATE TABLE IF NOT EXISTS moviedetect.admin_preference (
  source TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS moviedetect.admin_resolution (
  queue TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  PRIMARY KEY (queue, item_id)
);
CREATE TABLE IF NOT EXISTS moviedetect.admin_activity (
  id TEXT PRIMARY KEY,
  actor INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  created TEXT NOT NULL
);

ALTER TABLE moviedetect.admin_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE moviedetect.admin_resolution ENABLE ROW LEVEL SECURITY;
ALTER TABLE moviedetect.admin_activity ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON moviedetect.admin_preference TO moviedetect_app;
GRANT SELECT, INSERT, DELETE ON moviedetect.admin_resolution TO moviedetect_app;
GRANT SELECT, INSERT ON moviedetect.admin_activity TO moviedetect_app;

CREATE POLICY backend_admin_preference ON moviedetect.admin_preference TO moviedetect_app USING (true) WITH CHECK (true);
CREATE POLICY backend_admin_resolution ON moviedetect.admin_resolution TO moviedetect_app USING (true) WITH CHECK (true);
CREATE POLICY backend_admin_activity ON moviedetect.admin_activity TO moviedetect_app USING (true) WITH CHECK (true);
