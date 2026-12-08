CREATE TABLE IF NOT EXISTS catalog_index (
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
CREATE INDEX IF NOT EXISTS catalog_index_kind_year ON catalog_index (kind,year DESC,title,id);
CREATE TABLE IF NOT EXISTS catalog_sync_cursor (
  id INTEGER PRIMARY KEY CHECK (id=1),
  cursor TEXT NOT NULL
);
