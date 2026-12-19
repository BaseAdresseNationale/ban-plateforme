BEGIN;

-- Métadonnées techniques uniquement : ni lignes BAL ni identité métier.
CREATE TABLE ban.writer_deposit (
  id text PRIMARY KEY,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  rank bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  postgres_done boolean NOT NULL DEFAULT false,
  with_ids boolean,
  completed boolean NOT NULL DEFAULT false,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  disposition text NOT NULL DEFAULT 'ready' CHECK (disposition IN ('ready', 'waiting', 'quarantine')),
  due_at timestamptz,
  CHECK (NOT postgres_done OR with_ids IS NOT NULL),
  CHECK (NOT completed OR postgres_done)
);

CREATE TABLE ban.writer_partition (
  key text PRIMARY KEY,
  rank bigint NOT NULL REFERENCES ban.writer_deposit(rank)
);

COMMIT;
