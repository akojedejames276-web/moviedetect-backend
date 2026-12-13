CREATE TABLE moviedetect.push_devices (
 endpoint TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES moviedetect.users(id) ON DELETE CASCADE,
 p256dh TEXT NOT NULL,auth TEXT NOT NULL,checked_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE moviedetect.push_deliveries (
 endpoint TEXT NOT NULL REFERENCES moviedetect.push_devices(endpoint) ON DELETE CASCADE,
 notice_id TEXT NOT NULL,sent_at TEXT NOT NULL,PRIMARY KEY(endpoint,notice_id)
);
ALTER TABLE moviedetect.push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE moviedetect.push_deliveries ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON moviedetect.push_devices,moviedetect.push_deliveries TO moviedetect_app;
CREATE POLICY backend_push_devices ON moviedetect.push_devices TO moviedetect_app USING (true) WITH CHECK (true);
CREATE POLICY backend_push_deliveries ON moviedetect.push_deliveries TO moviedetect_app USING (true) WITH CHECK (true);
