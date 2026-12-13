CREATE TABLE IF NOT EXISTS push_devices (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  checked_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS push_deliveries (
  endpoint TEXT NOT NULL REFERENCES push_devices(endpoint) ON DELETE CASCADE,
  notice_id TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY(endpoint,notice_id)
);
