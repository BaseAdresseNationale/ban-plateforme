BEGIN;

CREATE TABLE district_admin.authorized_cog (
  cog varchar(5) COLLATE "C" PRIMARY KEY CHECK (cog ~ '^(?:[0-9]{5}|2[AB][0-9]{3})$'),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE district_admin.authorized_cog IS
  'Exceptions autorisant certains transferts d’identifiants entre communes ; pas un référentiel COG.';

CREATE TABLE district_admin.exception_event_outbox (
  id uuid PRIMARY KEY,
  event jsonb NOT NULL CHECK (
    jsonb_typeof(event) = 'object'
    AND event ? 'eventId'
    AND event->>'eventId' = id::text
    AND event @> '{"schemaVersion":1,"producer":"ban-district-admin"}'::jsonb
  ),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE district_admin.exception_event_outbox IS
  'Notifications d’exceptions conservées jusqu’à confirmation de publication.';

COMMIT;
