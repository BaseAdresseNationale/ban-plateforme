-- Les lignes existantes restent lisibles. Après la bascule, un ancien collecteur
-- qui omet la version ne doit plus pouvoir confirmer une collecte sans livraison.
BEGIN;
ALTER TABLE ban_report.event ADD COLUMN collector_version smallint NOT NULL DEFAULT 1;
ALTER TABLE ban_report.event ALTER COLUMN collector_version DROP DEFAULT;
COMMENT ON COLUMN ban_report.event.collector_version IS
'1 pour le journal antérieur à la bascule, 2 pour la collecte avec préparation des livraisons.';
COMMIT;
