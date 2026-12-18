CREATE TABLE IF NOT EXISTS NatsAccountDeleteClaims (
    id INT AUTO_INCREMENT PRIMARY KEY,
    account_public_key TEXT NOT NULL,
    account_name TEXT,
    claim TEXT NOT NULL,
    created_at DATETIME,
    updated_at DATETIME,
    UNIQUE KEY nats_account_delete_claims_account_public_key (account_public_key(255))
);
