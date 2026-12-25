CREATE TABLE IF NOT EXISTS NatsAccountDeleteClaims (
    id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    account_public_key TEXT UNIQUE NOT NULL,
    account_name TEXT,
    claim TEXT NOT NULL,
    created_at DATETIME,
    updated_at DATETIME
);
