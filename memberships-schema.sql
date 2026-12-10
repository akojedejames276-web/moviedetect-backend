CREATE TABLE IF NOT EXISTS membership_pauses (
  membership_id TEXT PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
  paused_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_customers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sandbox INTEGER NOT NULL,
  stripe_customer_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (user_id,sandbox)
);
CREATE TABLE IF NOT EXISTS membership_controls (
  membership_id TEXT PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
  manual_reference TEXT,
  replaced_at TEXT
);
