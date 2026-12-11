BEGIN;
CREATE TABLE IF NOT EXISTS krevfi.automation_jobs (
  network text NOT NULL, owner text NOT NULL, id text NOT NULL, next_at bigint, value jsonb NOT NULL,
  PRIMARY KEY (network, owner, id)
);
CREATE INDEX IF NOT EXISTS trading_automation_due_idx ON krevfi.automation_jobs (network, next_at) WHERE next_at IS NOT NULL;
REVOKE ALL ON TABLE krevfi.automation_jobs FROM PUBLIC, anon, authenticated;
COMMIT;
