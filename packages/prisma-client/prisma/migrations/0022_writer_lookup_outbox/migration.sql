BEGIN;

-- La demande reste disponible jusqu’à confirmation du routage, même après redémarrage.
CREATE TABLE ban.writer_lookup_outbox (
  rank bigint PRIMARY KEY REFERENCES ban.writer_deposit(rank),
  payload text NOT NULL,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 4),
  due_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX writer_lookup_due ON ban.writer_lookup_outbox (due_at, rank) WHERE attempts < 4;

COMMIT;
