CREATE TABLE IF NOT EXISTS moviedetect.catalog_index (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  year INTEGER NOT NULL,
  rating REAL NOT NULL,
  genres TEXT NOT NULL,
  countries TEXT NOT NULL,
  search_text TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS catalog_index_kind_year ON moviedetect.catalog_index (kind,year DESC,title,id);
CREATE TABLE IF NOT EXISTS moviedetect.catalog_sync_cursor (
  id INTEGER PRIMARY KEY CHECK (id=1),
  cursor TEXT NOT NULL
);

ALTER TABLE moviedetect.catalog_index ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON moviedetect.catalog_index TO moviedetect_app;
CREATE POLICY backend_catalog_index ON moviedetect.catalog_index TO moviedetect_app USING (true) WITH CHECK (true);

ALTER TABLE moviedetect.catalog_sync_cursor ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON moviedetect.catalog_sync_cursor TO moviedetect_app;
CREATE POLICY backend_catalog_sync_cursor ON moviedetect.catalog_sync_cursor TO moviedetect_app USING (true) WITH CHECK (true);
