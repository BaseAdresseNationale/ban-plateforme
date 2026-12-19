-- Une absence de numéro reste distincte d'un zéro, y compris dans l'historique.
-- Aucun numéro existant n'est converti.
BEGIN;
ALTER TABLE ban.address ALTER COLUMN number DROP NOT NULL;
ALTER TABLE ban.address_h ALTER COLUMN number DROP NOT NULL;
COMMIT;
