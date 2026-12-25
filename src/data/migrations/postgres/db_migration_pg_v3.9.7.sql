CREATE TABLE IF NOT EXISTS "NatsAccountDeleteClaims" (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY NOT NULL,
    account_public_key TEXT UNIQUE NOT NULL,
    account_name TEXT,
    claim TEXT NOT NULL,
    created_at TIMESTAMPTZ(0),
    updated_at TIMESTAMPTZ(0)
);
