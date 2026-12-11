BEGIN;

CREATE SCHEMA IF NOT EXISTS krevfi;
REVOKE ALL ON SCHEMA krevfi FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS krevfi.connections (
  network text NOT NULL, owner text NOT NULL, venue text NOT NULL, account text NOT NULL, secret text NOT NULL,
  PRIMARY KEY (network, owner, venue), UNIQUE (network, venue, account)
);
CREATE TABLE IF NOT EXISTS krevfi.reya_signer_setup (
  network text NOT NULL, owner text NOT NULL, expires bigint NOT NULL, secret text NOT NULL,
  PRIMARY KEY (network, owner)
);
CREATE TABLE IF NOT EXISTS krevfi.positions (
  network text NOT NULL, owner text NOT NULL, id text NOT NULL, value jsonb NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY, PRIMARY KEY (network, owner, id)
);
CREATE TABLE IF NOT EXISTS krevfi.quotes (
  network text NOT NULL, owner text NOT NULL, id text NOT NULL, expires bigint NOT NULL, value jsonb NOT NULL,
  PRIMARY KEY (network, owner)
);

CREATE INDEX IF NOT EXISTS trading_position_history_idx ON krevfi.positions (network, owner, sequence DESC);
CREATE INDEX IF NOT EXISTS trading_active_position_idx ON krevfi.positions (network, owner)
  WHERE (value->>'status') NOT IN ('closed', 'no_fill');
CREATE INDEX IF NOT EXISTS trading_quote_expiry_idx ON krevfi.quotes (expires);
CREATE INDEX IF NOT EXISTS trading_reya_expiry_idx ON krevfi.reya_signer_setup (expires);
REVOKE ALL ON ALL TABLES IN SCHEMA krevfi FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA krevfi FROM PUBLIC, anon, authenticated;

COMMIT;
