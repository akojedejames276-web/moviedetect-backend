SET search_path TO moviedetect;
CREATE TABLE IF NOT EXISTS account_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  avatar TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark','light')),
  installment_reminders INTEGER NOT NULL DEFAULT 0 CHECK (installment_reminders IN (0,1)),
  verified_at TEXT
);
CREATE TABLE IF NOT EXISTS email_verifications (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  expires BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS payment_record_dates (
  membership_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  paid_at TEXT NOT NULL,
  PRIMARY KEY (membership_id,step),
  FOREIGN KEY (membership_id,step) REFERENCES membership_payments(membership_id,step) ON DELETE CASCADE
);
GRANT SELECT,INSERT,UPDATE,DELETE ON account_profiles,email_verifications,payment_record_dates TO moviedetect_app;
ALTER TABLE account_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_record_dates ENABLE ROW LEVEL SECURITY;
CREATE POLICY backend_profiles ON account_profiles TO moviedetect_app USING (true) WITH CHECK (true);
CREATE POLICY backend_verifications ON email_verifications TO moviedetect_app USING (true) WITH CHECK (true);
CREATE POLICY backend_payment_dates ON payment_record_dates TO moviedetect_app USING (true) WITH CHECK (true);
