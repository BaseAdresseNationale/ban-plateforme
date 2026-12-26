-- Compatibilité de lecture avec les sessions vérifiées par le service d’identité.
-- Une ancienne ligne sans empreinte ne peut jamais authentifier un agent.
BEGIN;
ALTER TABLE ban.session
  ADD COLUMN IF NOT EXISTS "tokenHash" varchar(64),
  ADD COLUMN IF NOT EXISTS "expiresAt" timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS "lastSeenAt" timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX IF NOT EXISTS session_token_hash_key ON ban.session ("tokenHash");
COMMIT;
