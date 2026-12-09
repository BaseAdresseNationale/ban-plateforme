# Qualification PostgreSQL des objets publiés

Le test `src/export/generate.postgres.test.ts` vérifie les requêtes de production
des trois types d'objets : états historiques, enrichissements courants, AFNOR,
parcelles, couples postaux et coordonnées projetées. Il vérifie aussi la lecture
SQL et la projection d'un signalement. Il ne remplace pas une mesure de volumétrie
ni une recette avec un véritable service S3.

La suite ordinaire ignore cette intégration. Le test exige une base neuve dédiée :
nom `ban_export_validation_tmp`, propriétaire `ban_export_v05_test`, hôte
`127.0.0.1`, port explicite et commentaire `ban-export-v05 isolated`.
Il vérifie cette identité avant toute écriture. Les fixtures et la désactivation
des triggers de test sont transactionnelles et annulées à la fin.

## Préparer une instance jetable

Depuis la racine, avec Docker disponible et les dépendances verrouillées préparées,
choisir un nom de conteneur libre. Les identifiants ci-dessous sont fictifs.
Aucun volume ni service existant n'est utilisé.

```sh
# Créer uniquement cette instance, avec un port loopback attribué librement.
validation_container=ban-export-publication-validation
docker run --rm --detach --name "$validation_container" \
  --label codex.task=ban-export-v05 --tmpfs /var/lib/postgresql/data:rw \
  -e POSTGRES_USER=ban_export_v05_test -e POSTGRES_PASSWORD=fixture-export-v05 \
  -e POSTGRES_DB=ban_export_validation_tmp -p 127.0.0.1::5432 postgres:17-alpine

# Attendre que cette instance soit prête, puis relever son port.
docker exec "$validation_container" pg_isready -U ban_export_v05_test -d ban_export_validation_tmp
docker port "$validation_container" 5432/tcp

# Vérifier la destination et poser le marqueur exigé par le test.
docker exec "$validation_container" psql -U ban_export_v05_test \
  -d ban_export_validation_tmp -v ON_ERROR_STOP=1 \
  -c "SELECT current_database(), session_user; COMMENT ON DATABASE ban_export_validation_tmp IS 'ban-export-v05 isolated';"

# Installer uniquement le schéma synthétique et les fonctions de signalements.
docker exec -i "$validation_container" psql -U ban_export_v05_test \
  -d ban_export_validation_tmp -v ON_ERROR_STOP=1 \
  < packages/prisma-client/tests/support/export-schema.sql
docker exec -i "$validation_container" psql -U ban_export_v05_test \
  -d ban_export_validation_tmp -v ON_ERROR_STOP=1 \
  < packages/prisma-client/prisma/migrations/0015_change_reports/migration.sql
```

## Exécuter le test

Remplacer `PORT_ATTRIBUE` par le port relevé ci-dessus. Ne pas charger de `.env`
personnel ; les autres connexions sont volontairement fictives et inutilisées.
Les packages internes doivent avoir été générés/construits selon le guide du dépôt.

```sh
# Qualifier la publication sur cette seule base dédiée.
PG_URL=postgres://127.0.0.1:1/unused \
PG_HOST=127.0.0.1 PG_PORT=1 PG_DB=unused PG_USER=test PG_PASSWORD=test \
MONGO_HOST=127.0.0.1 MONGO_PORT=1 MONGO_DB=unused MONGO_USER='' MONGO_PASSWORD='' \
RABBITMQ_HOST=127.0.0.1 RABBITMQ_PORT=1 RABBITMQ_USER=test RABBITMQ_PASSWORD=test \
RUN_EXPORT_V05_POSTGRES_TESTS=1 \
EXPORT_V05_TEST_URL='postgres://ban_export_v05_test:fixture-export-v05@127.0.0.1:PORT_ATTRIBUE/ban_export_validation_tmp' \
pnpm --filter @ban/ban-core-exporter exec vitest run src/export/generate.postgres.test.ts

# Arrêter seulement le conteneur créé pour cette recette ; --rm et tmpfs retirent ses données.
docker stop "$validation_container"
```
