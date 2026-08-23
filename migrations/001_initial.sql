CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS operations (
  operation_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (char_length(currency) = 3),
  payment_method TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'PROVIDER_CONFIRMED', 'COMPLETED', 'FAILED', 'UNKNOWN')),
  provider_payment_id TEXT UNIQUE,
  response JSONB,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS operations_provider_payment_id_idx
  ON operations (provider_payment_id);

CREATE TABLE IF NOT EXISTS wallets (
  user_id TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (char_length(currency) = 3),
  balance_minor BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, currency)
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  ledger_entry_id BIGSERIAL PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE REFERENCES operations(operation_id),
  user_id TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (char_length(currency) = 3),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  entry_type TEXT NOT NULL CHECK (entry_type = 'CASH_IN'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider_event_id TEXT PRIMARY KEY,
  provider_payment_id TEXT NOT NULL,
  idempotency_key TEXT,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS webhook_events_payment_idx
  ON webhook_events (provider_payment_id);

CREATE INDEX IF NOT EXISTS webhook_events_idempotency_idx
  ON webhook_events (idempotency_key);
