BEGIN;

-- La collecte et la création des livraisons appartiennent à la même transaction.
CREATE TABLE ban_report.delivery (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES ban_report.event(id),
  subscription_id uuid NOT NULL REFERENCES ban.subscribers(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','inflight','delivered','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  claim_token uuid,
  last_reason text CHECK (last_reason IN ('destination_refused','http_failure','transport_failure','lease_expired','subscription_disabled')),
  http_status integer CHECK (http_status BETWEEN 100 AND 599),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE (event_id, subscription_id)
);
CREATE INDEX delivery_ready ON ban_report.delivery (available_at,created_at)
  WHERE state IN ('pending','inflight');

COMMIT;
