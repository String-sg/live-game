-- Pearl Exchange migration 001 (13 Dec 2026). Safe to run more than once.
-- Run in the Neon SQL editor BEFORE deploying the code that needs it.

-- Each player gets a private token at join; only its SHA-256 hash is stored.
-- Players who joined before this migration have no token and must rejoin.
ALTER TABLE players ADD COLUMN IF NOT EXISTS token_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS players_token_hash_key ON players (token_hash);

-- At most one running round per game, enforced by the database as well as the API.
-- If this fails, a game already has two active rounds: end the older one first.
CREATE UNIQUE INDEX IF NOT EXISTS rounds_one_active_per_session
  ON rounds (session_id) WHERE status = 'active';
