CREATE TABLE IF NOT EXISTS app_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT app_users_email_normalized CHECK (email = LOWER(BTRIM(email)))
);

CREATE UNIQUE INDEX IF NOT EXISTS app_users_email_unique
  ON app_users (email);

CREATE TABLE IF NOT EXISTS user_finance_data (
  user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{"tx":[],"lim":{},"cb":{},"cats":[],"acc":[],"pat":[],"snap":[]}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A tabela de sessões é criada automaticamente por connect-pg-simple
-- (createTableIfMissing: true) na inicialização do servidor.
