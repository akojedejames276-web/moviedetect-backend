SET search_path TO moviedetect;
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
GRANT SELECT,INSERT,UPDATE,DELETE ON membership_pauses,billing_customers TO moviedetect_app;
ALTER TABLE membership_pauses ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY backend_membership_pauses ON membership_pauses TO moviedetect_app USING (true) WITH CHECK (true);
CREATE POLICY backend_billing_customers ON billing_customers TO moviedetect_app USING (true) WITH CHECK (true);
