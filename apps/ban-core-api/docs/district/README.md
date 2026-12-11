# Lecture des communes

Le routeur lit les communes BAN dans PostgreSQL avec le pool déjà utilisé par l’API.
Les contrats HTTP sont dans [OpenAPI](../../src/routes/district/openapi.yaml).
Les factories du routeur, des handlers et du repository n’ouvrent aucune connexion
et ne chargent aucun fichier d’environnement à l’import.

## Compatibilité

La lecture UUID inclut les objets inactifs. La recherche COG retourne un tableau,
cherche aussi le rattachement `mainCog` et conserve le tri PostgreSQL : activité,
commune principale, premier libellé. Les libellés, métadonnées et dates sont conservés.
`config` et `range_validity` sont exclus. `lastRecordDate` est absent sans plage ou pour une plage vide,
mais vaut `null` pour une borne basse non définie. Une syntaxe UUID invalide répond
500 comme le contrat historique, après validation du type UUID par PostgreSQL.
Les formes UUID PostgreSQL sans tirets ou entre accolades restent acceptées.
Une recherche COG sans résultat répond 404. Les query sont ignorées.

Aucune authentification n’est ajoutée à ces handlers de lecture. Les protections
d’infrastructure éventuelles doivent être conservées au déploiement.
Le comptage inclut seulement les adresses et toponymes actifs, même si leur commune
est inactive. Une commune existante vide retourne deux nombres zéro ; une commune
inconnue retourne 404. Le champ `districtID` du comptage conserve exactement
la graphie UUID reçue (majuscules, sans tirets ou accolades), comme le contrat historique.
Existence et compteurs sont lus dans une même instruction SQL.
Aucune écriture de commune, configuration, certification ou donnée historique.

## Recette humaine sans services métier

Dans un terminal A à la racine du worktree, utiliser les versions des manifestes
avec les dépendances installées. Ce bloc démarre un serveur HTTP loopback éphémère
avec le vrai routeur et un repository fictif ; aucun PostgreSQL, Mongo ou RabbitMQ
n’est contacté. Il ne valide pas les requêtes SQL. Aucun dossier/fichier n’est créé.

```sh
# Démarrage du routeur réel sur une commune synthétique inactive
pnpm --filter @ban/ban-core-api exec tsx --input-type=module <<'JS'
import express from 'express'
import { createDistrictReadRouter } from './src/routes/district/index.ts'
const commune = {
  id: '00000000-0000-4000-8000-000000096001',
  labels: [{ isoCode: 'fra', value: 'Commune fictive' }],
  updateDate: '2026-01-03T10:00:00.000Z',
  meta: { insee: { cog: '96001' } },
  isActive: false
}
const repository = {
  findById: async id => {
    if (id === 'invalid-uuid') throw new Error('Erreur fictive de repository')
    return id === commune.id ? commune : undefined
  },
  findByCog: async cog => cog === '96001' ? [commune] : [],
  findCounts: async id => id === commune.id
    ? { districtID: id, commonToponymCount: 2, addressCount: 3 }
    : undefined
}
const app = express()
app.use('/api/district', createDistrictReadRouter(repository))
const server = app.listen(0, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}`)
})
process.once('SIGINT', () => server.close())
JS
```

Dans un terminal B à la racine, remplacer `PORT_AFFICHE` par le port de A.
Aucun jeton n’est demandé par ces lectures.

```sh
# Sélection du serveur fictif local
export DISTRICT_REVIEW_URL='http://127.0.0.1:PORT_AFFICHE'
# Lecture UUID de la commune inactive
curl --include "$DISTRICT_REVIEW_URL/api/district/00000000-0000-4000-8000-000000096001"
# Recherche par code de commune
curl --include "$DISTRICT_REVIEW_URL/api/district/cog/96001"
# Comptage fictif des objets actifs
curl --include "$DISTRICT_REVIEW_URL/api/district/count/00000000-0000-4000-8000-000000096001"
# Refus d’un identifiant absent
curl --include "$DISTRICT_REVIEW_URL/api/district/00000000-0000-4000-8000-000000096002"
# Simulation d’un refus de type par le repository fictif
curl --include "$DISTRICT_REVIEW_URL/api/district/invalid-uuid"
```

Attendre 200 avec une enveloppe `date/status/message/response` : objet pour l’UUID,
tableau pour le COG, `isActive=false` conservé. Le comptage répond 200 avec les nombres fictifs `commonToponymCount=2` et
`addressCount=3`. L’identifiant absent répond 404 avec
`Request ID unknown` et un objet `response` vide. Un UUID mal formé répond 500
avec `Internal server error`, sans information SQL.
Arrêter uniquement le processus de A avec `Ctrl+C` ; aucune ressource à supprimer.

## Vérification automatisée

Dans un terminal à la racine, après construction des packages partagés :

```sh
# Unités du routeur, des handlers, du repository et du contrat
pnpm --filter @ban/ban-core-api exec vitest run src/routes/district
# Compilation de l’API
pnpm --filter @ban/ban-core-api build
```

Le lancement complet de l’API conserve ses prérequis PostgreSQL/RabbitMQ et son
chargement de configuration existants. Ne pas utiliser une base ou un broker partagé
pour la recette ; le serveur ci-dessus permet la relecture HTTP sans ces services.

## Intégration PostgreSQL explicite

Depuis la racine, Docker local et l’image `postgres:17-alpine` déjà présente :

```sh
# Contrat SQL sur un conteneur PostgreSQL créé et retiré par le test
RUN_DISTRICT_POSTGRES_TESTS=1 pnpm --filter @ban/ban-core-api exec vitest run src/routes/district/district.postgres.test.ts
```

Le test refuse un daemon distant, ne télécharge aucune image, crée une base et un
rôle fictifs propres au conteneur, vérifie leur identité avant création du schéma,
et ne retire que son conteneur identifié et labellisé. Stockage en tmpfs ; aucun
volume persistant. Il vérifie les requêtes de lecture et les types/plages PostgreSQL,
pas l’ensemble des migrations BAN. Sans activation, aucune connexion n’est ouverte.
