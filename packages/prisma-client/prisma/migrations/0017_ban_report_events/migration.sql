CREATE SCHEMA IF NOT EXISTS ban_report;

CREATE TABLE ban_report.event (
    producer text NOT NULL,
    event_id text NOT NULL,
    id uuid NOT NULL UNIQUE,
    fingerprint char(64) NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (producer, event_id),
    CHECK (length(producer) BETWEEN 1 AND 64),
    CHECK (length(event_id) BETWEEN 1 AND 128),
    CHECK (jsonb_typeof(payload) = 'object'),
    CHECK (payload->>'schemaVersion' = '1'),
    CHECK (payload->>'producer' = producer AND payload->>'eventId' = event_id)
);

CREATE INDEX report_event_created_at_idx ON ban_report.event (created_at);

COMMENT ON TABLE ban_report.event IS
'Journal durable des événements de révision et opérationnels ; aucune rétention automatique.';
