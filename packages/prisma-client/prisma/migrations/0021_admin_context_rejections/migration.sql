BEGIN;
-- L'ancienne commande omet la révision et n'inscrit aucune livraison.
-- Exiger une valeur explicite bloque aussi son INSERT ... ON CONFLICT.
ALTER TABLE district_admin.context ALTER COLUMN revision DROP DEFAULT;
ALTER TABLE district_admin.outbox ADD COLUMN rejected_at timestamptz;
COMMENT ON COLUMN district_admin.outbox.rejected_at IS
  'Validation refusée par le relais. Une nouvelle révision ou une reprise explicite lève le rejet.';
COMMIT;
