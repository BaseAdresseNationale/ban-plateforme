# Recette humaine — diffusion du contexte administratif

**État : proposée, non exécutée comme recette humaine.** Le contrat automatisé des mêmes
frontières a été vérifié séparément le 5 décembre 2026. Cette recette observe le cache source
Mongo du contexte administratif ; la publication des documents lookup et leur lecture HTTP V1
nécessitent des composants distincts.

Prérequis : nouveau worktree isolé sur la version à vérifier, Node.js et pnpm aux versions du manifeste,
Docker local et images
**déjà présentes** `postgis/postgis:17-3.4`, `mongo:6`, `rabbitmq:3.13-management`. Aucun `.env`
personnel, service métier partagé ni donnée réelle. Conserver un seul terminal à la racine du
worktree pour tous les blocs ; ses variables et PID seront nécessaires jusqu'au nettoyage.

## Préparer les ressources jetables

Le bloc crée automatiquement un dossier de logs ignoré et trois conteneurs propres à cette
recette, sans volume persistant. Vérifier les noms, labels et ports affichés avant de continuer.
L'installation reste figée ; aucune commande de démarrage global du projet n'est utilisée.

```sh
# Vérification de l'absence de configuration personnelle
 test ! -e .env && test ! -e packages/prisma-client/.env
# Installation des dépendances verrouillées
pnpm install --frozen-lockfile --ignore-scripts
# Identifiant et dossier de logs propres à cette recette
export ADMIN_REVIEW_SUFFIX="$(node -p 'require("node:crypto").randomBytes(6).toString("hex")')"
export ADMIN_REVIEW_DIR="$PWD/working/admin-review-$ADMIN_REVIEW_SUFFIX"
mkdir -p "$ADMIN_REVIEW_DIR"
export ADMIN_REVIEW_PG="ban-admin-review-$ADMIN_REVIEW_SUFFIX-pg"
export ADMIN_REVIEW_MONGO="ban-admin-review-$ADMIN_REVIEW_SUFFIX-mongo"
export ADMIN_REVIEW_RABBIT="ban-admin-review-$ADMIN_REVIEW_SUFFIX-rabbit"
export ADMIN_REVIEW_DB="ban_admin_review_$ADMIN_REVIEW_SUFFIX"
# Création PostgreSQL temporaire, avec identifiants fictifs
 docker run -d --pull=never --name "$ADMIN_REVIEW_PG" \
  --label "ban.admin-review=$ADMIN_REVIEW_SUFFIX" --tmpfs /var/lib/postgresql/data \
  -p 127.0.0.1::5432 -e "POSTGRES_DB=$ADMIN_REVIEW_DB" \
  -e POSTGRES_USER=review -e POSTGRES_PASSWORD=synthetic-only postgis/postgis:17-3.4
# Création Mongo temporaire
 docker run -d --pull=never --name "$ADMIN_REVIEW_MONGO" \
  --label "ban.admin-review=$ADMIN_REVIEW_SUFFIX" --tmpfs /data/db --tmpfs /data/configdb \
  -p 127.0.0.1::27017 mongo:6
# Création RabbitMQ temporaire
 docker run -d --pull=never --name "$ADMIN_REVIEW_RABBIT" \
  --label "ban.admin-review=$ADMIN_REVIEW_SUFFIX" --tmpfs /var/lib/rabbitmq \
  -p 127.0.0.1::5672 -e RABBITMQ_DEFAULT_USER=review \
  -e RABBITMQ_DEFAULT_PASS=synthetic-only rabbitmq:3.13-management
# Lecture des identités, labels et ports des seuls conteneurs créés
 docker inspect --format '{{.Name}} {{json .Config.Labels}} {{json .NetworkSettings.Ports}}' \
  "$ADMIN_REVIEW_PG" "$ADMIN_REVIEW_MONGO" "$ADMIN_REVIEW_RABBIT"
```

Attendre que PostgreSQL et RabbitMQ soient prêts : répéter leurs contrôles jusqu'au succès,
puis vérifier que la base et le rôle retournés sont ceux créés ci-dessus.

```sh
# Vérification PostgreSQL et identité de destination
 docker exec "$ADMIN_REVIEW_PG" psql -U review -d "$ADMIN_REVIEW_DB" \
  -c 'SELECT current_database(), current_user;'
# Vérification du broker dédié
 docker exec "$ADMIN_REVIEW_RABBIT" rabbitmq-diagnostics -q ping
# Configuration explicite des seules destinations de recette
export PG_HOST=127.0.0.1 PG_USER=review PG_PASSWORD=synthetic-only PG_DB="$ADMIN_REVIEW_DB"
export PG_PORT="$(docker port "$ADMIN_REVIEW_PG" 5432/tcp | cut -d: -f2)"
export PG_URL="postgresql://review:synthetic-only@127.0.0.1:$PG_PORT/$PG_DB?schema=ban"
export MONGO_HOST=127.0.0.1 MONGO_DB="$ADMIN_REVIEW_DB" MONGO_USER= MONGO_PASSWORD=
export MONGO_PORT="$(docker port "$ADMIN_REVIEW_MONGO" 27017/tcp | cut -d: -f2)"
export RABBITMQ_HOST=127.0.0.1 RABBITMQ_USER=review RABBITMQ_PASSWORD=synthetic-only RABBITMQ_VHOST=/
export RABBITMQ_PORT="$(docker port "$ADMIN_REVIEW_RABBIT" 5672/tcp | cut -d: -f2)"
# Migration et compilation sans référentiel externe
pnpm db:migrate:deploy
pnpm db:generate
pnpm build:packages
pnpm --filter @ban/ban-core-writer build
pnpm --filter @ban/ban-district-admin build
```

## Observer puis actualiser le contexte

Créer un district fictif puis enregistrer une fixture locale par le repository du service.
Ce seed de recette ne télécharge aucun référentiel et n'est pas une procédure de correction
d'une base existante. Attendre `updated`, puis une révision `1` dans la projection Mongo.

```sh
# Création de la commune fictive dans la seule base jetable
 docker exec -i "$ADMIN_REVIEW_PG" psql -v ON_ERROR_STOP=1 -U review -d "$ADMIN_REVIEW_DB" <<'SQL'
INSERT INTO ban.district (id,labels,"updateDate",config,meta,range_validity,"isActive") VALUES
('11111111-1111-4111-8111-111111111101',
 ARRAY['{"isoCode":"fra","value":"COMMUNE FICTIVE"}'::jsonb], '2026-01-01', '{}',
 '{"insee":{"cog":"96001"}}', tstzrange('2026-01-01',NULL), true);
SQL
# Enregistrement de la fixture administrative synthétique et de sa livraison
node --import tsx --input-type=module <<'JS'
import { pool } from './packages/prisma-client/dist/index.js'
import { createDistrictRepository } from './apps/ban-district-admin/src/repository.ts'
import { administrativeUpdate, districtId } from './apps/ban-district-admin/src/test-support.ts'
try { console.log(await createDistrictRepository(pool).save(districtId, '96001', administrativeUpdate, true)) }
finally { await pool.end() }
JS
# Démarrage des deux processus propres à la recette et conservation de leurs PID
node apps/ban-core-writer/dist/index.js > "$ADMIN_REVIEW_DIR/writer.log" 2>&1 &
export ADMIN_REVIEW_WRITER_PID=$!
node apps/ban-district-admin/dist/worker.js > "$ADMIN_REVIEW_DIR/admin.log" 2>&1 &
export ADMIN_REVIEW_WORKER_PID=$!
# Observation de la projection administrative source
 docker exec "$ADMIN_REVIEW_MONGO" mongosh --quiet "$MONGO_DB" --eval \
  'db.administrativeContexts.find({}, {_id:1,revision:1,"context.population":1}).toArray()'
```

Répéter l'observation si le relais n'a pas encore livré. Attendre un document pour la commune
fictive, `revision: 1`, population `0`. Effectuer ensuite l'actualisation fictive :

```sh
# Actualisation administrative locale, sans mutation des métadonnées BAN
node --import tsx --input-type=module <<'JS'
import { pool } from './packages/prisma-client/dist/index.js'
import { contentHash } from './apps/ban-district-admin/src/context.ts'
import { createDistrictRepository } from './apps/ban-district-admin/src/repository.ts'
import { administrativeUpdate, districtId } from './apps/ban-district-admin/src/test-support.ts'
const context = { ...administrativeUpdate.context, population: 42 }
try { console.log(await createDistrictRepository(pool).save(districtId, '96001', {
  ...administrativeUpdate, context, contentHash: contentHash(administrativeUpdate.reference, context),
}, true)) } finally { await pool.end() }
JS
# Observation de la nouvelle révision et de la population
 docker exec "$ADMIN_REVIEW_MONGO" mongosh --quiet "$MONGO_DB" --eval \
  'db.administrativeContexts.find({}, {_id:1,revision:1,"context.population":1}).toArray()'
# Vérification de la livraison accomplie
 docker exec "$ADMIN_REVIEW_PG" psql -U review -d "$ADMIN_REVIEW_DB" \
  -c 'SELECT * FROM district_admin.outbox;'
```

Attendre `revision: 2`, population `42`, et une outbox vide. Refaire le même bloc d'actualisation :
il doit afficher `unchanged`, sans révision `3`. Les logs restent dans le dossier dédié.

## Vérifier le réamorçage

Dans le même terminal, vérifier à nouveau le label et le nom de la base de recette avant
de rediffuser le contexte fictif. La première commande doit afficher `true` et la seconde
le nom attendu. Arrêter la recette en cas d’écart.

```sh
# Identité du conteneur et de la base
test "$(docker inspect --format '{{index .Config.Labels "ban.admin-review"}}' "$ADMIN_REVIEW_PG")" = "$ADMIN_REVIEW_SUFFIX" && echo true
docker exec "$ADMIN_REVIEW_PG" psql -U review -d "$ADMIN_REVIEW_DB" -Atc 'SELECT current_database()'
```

Avec le relais de recette actif et sans nouvelle actualisation, rediffuser l’unique contexte.

```sh
# Remise en attente des contextes éligibles
docker exec -i "$ADMIN_REVIEW_PG" psql -v ON_ERROR_STOP=1 -U review -d "$ADMIN_REVIEW_DB" \
  < apps/ban-district-admin/sql/requeue-contexts.sql
```

Attendre une insertion, puis vérifier comme ci-dessus une outbox vide et la même révision
`2` dans Mongo. Le contrat automatisé simule en plus la perte de la projection.

## Vérifier un contexte absent et nettoyer

```sh
# Consultation d'une commune inexistante, sans accès à une référence externe
pnpm --filter @ban/ban-district-admin district read \
  --district 11111111-1111-4111-8111-111111111199
```

Attendre JSON `status: missing`, raison `district-missing`, et code de sortie non nul.
Un message BAL pour cette commune serait mis en quarantaine et ne compterait pas comme un
enrichissement réussi. Les unités et le contrat transversal couvrent ce raccord asynchrone.

Après inspection, arrêter les PID enregistrés puis contrôler une dernière fois les labels avant
de supprimer **uniquement** les trois conteneurs créés ici. Ne pas remplacer les noms par une
liste globale de conteneurs.

```sh
# Arrêt des seuls processus créés pour cette recette
kill "$ADMIN_REVIEW_WORKER_PID" "$ADMIN_REVIEW_WRITER_PID"
# Vérification finale des labels de propriété
 docker inspect --format '{{.Name}} {{index .Config.Labels "ban.admin-review"}}' \
  "$ADMIN_REVIEW_PG" "$ADMIN_REVIEW_MONGO" "$ADMIN_REVIEW_RABBIT"
# Suppression des seules ressources éphémères identifiées
 docker rm -f "$ADMIN_REVIEW_PG" "$ADMIN_REVIEW_MONGO" "$ADMIN_REVIEW_RABBIT"
# Suppression des seuls logs de cette recette et de leur dossier
rm -- "$ADMIN_REVIEW_DIR/writer.log" "$ADMIN_REVIEW_DIR/admin.log"
rmdir -- "$ADMIN_REVIEW_DIR"
```
