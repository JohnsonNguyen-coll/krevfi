BEGIN;
CREATE TABLE IF NOT EXISTS krevfi.decibel_funding_hours (
  symbol text NOT NULL CHECK (symbol IN ('BTC', 'ETH', 'SOL')),
  funding_at bigint NOT NULL,
  funding_index numeric(39, 0) NOT NULL,
  mark_price bigint NOT NULL CHECK (mark_price > 0),
  ledger_version bigint NOT NULL,
  PRIMARY KEY (funding_at, symbol)
);
REVOKE ALL ON TABLE krevfi.decibel_funding_hours FROM PUBLIC, anon, authenticated;
COMMIT;
