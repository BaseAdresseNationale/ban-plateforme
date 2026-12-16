-- Réamorçage explicite après restauration du cache administratif.
-- Une livraison en attente ou rejetée conserve son état.
INSERT INTO district_admin.outbox (district_id, revision)
SELECT c.district_id, c.revision
FROM district_admin.context c
JOIN ban.district d ON d.id = c.district_id
WHERE d."isActive" AND d.meta->'insee'->>'cog' = c.source_cog
ON CONFLICT (district_id) DO NOTHING;
