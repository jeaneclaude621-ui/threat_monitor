-- Version 3.61: where the brief is mailed (any address, also for guests),
-- cleared once the mail is sent; mail_hash (SHA-256 of the address) keeps
-- the per-address limit without keeping the address.
ALTER TABLE briefs ADD COLUMN mail_to TEXT;
ALTER TABLE briefs ADD COLUMN mail_hash TEXT;
