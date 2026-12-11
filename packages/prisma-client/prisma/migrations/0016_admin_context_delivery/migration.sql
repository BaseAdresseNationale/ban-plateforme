-- [18.C.2] Livraison durable du contexte, indépendante des métadonnées et exports BAN.
BEGIN;
ALTER TABLE district_admin.context ADD COLUMN revision bigint NOT NULL DEFAULT 1
  CHECK (revision BETWEEN 1 AND 9007199254740991);
CREATE TABLE district_admin.outbox (
  district_id uuid PRIMARY KEY REFERENCES district_admin.context(district_id) ON DELETE RESTRICT,
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
);
-- Les contextes déjà disponibles doivent aussi rejoindre la projection de lecture.
INSERT INTO district_admin.outbox (district_id, revision)
SELECT district_id, revision FROM district_admin.context;
COMMENT ON TABLE district_admin.outbox IS
  'Révisions à diffuser ; suppression seulement après confirmation RabbitMQ, rejeux possibles.';
COMMIT;
