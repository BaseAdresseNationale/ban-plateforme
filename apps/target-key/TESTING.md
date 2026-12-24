# Vérifier target-key

Depuis la racine, avec les versions de Node.js et pnpm du manifeste et après installation figée,
génération de Prisma avec une URL fictive et compilation des packages :

```sh
pnpm --filter @ban/target-key test
pnpm --filter @ban/target-key build
pnpm --filter @ban/rabbitmq test
pnpm --filter @ban/api exec vitest run
pnpm --filter @ban/ban-core-writer exec vitest run src/helper.test.ts
pnpm --filter @ban/prisma-client test
```

Les unités n'ouvrent aucun service. Les packages workspace utilisés doivent être
construits. Le client Prisma doit être généré localement au préalable ; sa génération
n'autorise pas une migration. Ne pas copier un `.env` personnel.
L'installation figée vérifie la version commune de `normadresse` utilisée par les deux services.

Les intégrations sont ignorées par défaut. Avec Docker local et les images **déjà
présentes** `postgis/postgis:17-3.4` et `rabbitmq:3.13-management` :

```sh
RUN_TARGET_KEY_POSTGRES_TESTS=1 pnpm --filter @ban/target-key test:postgres
RUN_TARGET_KEY_SERVICE_TESTS=1 pnpm --filter @ban/target-key test:service
```

Chaque harness crée ses conteneurs (`--pull=never`), ports loopback libres, tmpfs,
base/vhost/files/labels uniques et données synthétiques. Il vérifie daemon local,
identité du conteneur et destination avant migration/seed ; nettoyage par ID après
vérification de propriété. Aucun endpoint existant n'est accepté en argument. Une
interruption brutale exige de vérifier les ressources de son lancement avant de les
supprimer ; ne jamais lancer un nettoyage Docker général.

`registry.postgres.test.ts` qualifie concurrence, collisions, rejeu, ambiguïtés,
renommages, transferts et rollback quand une clé calculée dépasse la limite.
La suite couvre aussi la simulation de l’import, le rejeu concurrent,
la reprise d’un code historique et l’annulation de l’initialisation en cas
d’échec PostgreSQL. Une attribution tardive simulée vérifie qu’un instantané
complété après l’initialisation est refusé sans remplacer le code déjà alloué.
Le test ne démarre pas le producteur historique.

Pour la simulation sans `PG_URL`, suivre le [tutoriel](docs/import-historique.md).
Dans son exemple fictif, deux UUID partagent un code. Attendre `ready`, un code
et une variante de casse. En remplaçant `96001_AB12` par `96001_ab12`, le compteur
de variantes revient à zéro. Aucune ligne source ne doit être affichée.

Pour contrôler les homonymes, repartir de l’exemple complet et remplacer dans la
seconde entrée `Voie B` par `Voie A` et `96001_ab12` par `96001_cd34`. La simulation
doit accepter les deux codes. Omettre ensuite le second `toponymId` doit donner
`blocked` et `ambiguous-label`. Avec des noms différents et deux codes, réutiliser
le premier UUID sur la seconde voie doit donner `blocked` et `ambiguous-toponym`.
Le tutoriel décrit le refus d’un fichier incomplet et le nettoyage de l’essai.

Sur PostgreSQL jetable, la régression vérifie aussi le rejeu, la résolution de
chaque homonyme par son UUID et le refus sans UUID ou avec un UUID inconnu.

`service.integration.test.ts` utilise le consommateur réel et vérifie les
confirmations, la quarantaine et le retour différé. Pour le cas d'indisponibilité,
la file de destination est absente pendant l'expiration puis créée. Le test
contrôle le corps et le compteur après retour, ainsi que l'en-tête d'expiration.
Dans le broker jetable, le TTL est de 100 ms et le délai de confirmation du worker
interne de transfert est de 1 s pour accélérer la recette.
Le scénario de dépassement applique un seuil de sortie réduit à 1 024 octets
dans le test, sans modifier RabbitMQ. Il vérifie l’annulation de la transaction
et la réception des octets originaux avec le motif en en-tête.

Le test transversal writer → schémas reste hors des `rootDir` applicatifs. Lui et les
exports existants requièrent une configuration factice pour leurs imports historiques :

```sh
export PG_HOST=127.0.0.1 PG_PORT=1 PG_DB=ban_target_key_unit PG_USER=test PG_PASSWORD=test
export MONGO_HOST=127.0.0.1 MONGO_PORT=1 MONGO_DB=ban_target_key_unit
export RABBITMQ_HOST=127.0.0.1 RABBITMQ_PORT=1 RABBITMQ_USER=test RABBITMQ_PASSWORD=test
pnpm exec vitest run tests/contracts/target-key-writer.contract.test.ts
pnpm --filter @ban/ban-core-exporter test
```

Ces commandes ne démarrent aucun service ni worker. Le contrat fait passer une BAL 1.4 et une BAL 1.5 synthétiques par le
parseur, l'enrichissement, la fusion et la projection du writer. Il vérifie
la conservation des clés et positions et l'absence d'adresse pour `99999`.
Les tests export vérifient que ciblage et sélection restent privés et ne créent
pas de faux DIFF. Le contrat appelle les fonctions métier directement, sans broker,
PostgreSQL ni MongoDB.

## Identifiants legacy dépréciés

Les tests homonymes `legacy-deprecated.test.ts` vérifient collisions successives,
rejeu, positions multiples, objets UUID distincts, toponymes sans adresse et bornes
d'échec. `bal-identities.test.ts` vérifie la règle existante désormais consommée par
le writer et target-key, dont `99999` et le numéro `0`.
Le contrat transversal suit les identifiants de `target-key` à travers le `merger`,
le regroupement du writer et les validateurs de persistance. Une ligne finale `99999`
doit conserver l’identifiant du toponyme partagé avec les adresses précédentes.
Pour un lieu-dit isolé, le test PostgreSQL vérifie le rejeu de la même attribution,
puis la réutilisation de son code par une adresse après renommage de la voie.
Le test FULL/DIFF existant vérifie l'absence de fuite de
`legacyDeprecatedId` et l'absence de faux événement DIFF.

Dans un terminal à la racine, après génération/compilation décrites ci-dessus et avec
la même configuration fictive sur le loopback, exécuter :

```sh
# Vérification des identités partagées
pnpm --filter @ban/shared-lib test
# Vérification du microservice et de ses erreurs/reprises simulées
pnpm --filter @ban/target-key test
# Vérification du passage writer, des validateurs et des exports existants
pnpm exec vitest run apps/ban-core-writer/src/helper.test.ts \
  packages/api/src/api/target-key-meta.test.ts \
  tests/contracts/target-key-writer.contract.test.ts \
  apps/ban-core-exporter/src/export/helpers/ban-standard-formatters.test.ts
```

La [recette humaine](docs/legacy-deprecated.md) fonctionne sans service et sans
configuration métier. Elle ne constitue pas une qualification Mongo/RabbitMQ de
la chaîne complète ; celle-ci nécessite un parcours combinant enrichissements,
publication Mongo et lecture HTTP.


Validation du 5 décembre 2026, Node.js 24.11.1 et pnpm 10.12.4 : installation figée
hors ligne, génération Prisma avec une URL fictive sans connexion, compilation
complète du workspace et suite ordinaire réussies. Les intégrations PostgreSQL,
RabbitMQ et S3 restent ignorées par défaut ; aucune infrastructure réelle n'a été
contactée par ces contrôles. Les avertissements Biome hérités sur `any` et une
assertion non nulle restent visibles ; aucune erreur Biome sur les fichiers du lot.


## Casse des UUID BAN

Les fixtures de régression utilisent des UUID synthétiques contenant `a–f`, puis leur
écriture majuscule : les exemples uniquement numériques ne vérifient pas cette égalité.
`bal-identities.test.ts`, `legacy-deprecated.test.ts` et `helper.test.ts` vérifient le
regroupement, les positions conservées et l’absence de mutation des champs source.
Le contrat transversal ajoute le producteur réel `prepareMessage`/`enrichMessage`,
le helper du writer et ses validateurs : une adresse en deux casses garde deux positions
et un seul identifiant legacy ; un autre UUID reste un objet distinct.

Dans un terminal à la racine du worktree avec Node.js et pnpm du manifeste, après génération
Prisma/construction des packages et avec les variables fictives documentées ci-dessus :

```sh
# Construction du contrat d'identité réellement consommé par les deux services
pnpm --filter @ban/shared-lib build
# Régressions du producteur, du regroupement et des validateurs, sans services
pnpm exec vitest run packages/shared-lib/src/bal-identities.test.ts \
  apps/target-key/src/legacy-deprecated.test.ts apps/ban-core-writer/src/helper.test.ts \
  tests/contracts/target-key-writer.contract.test.ts
```

Les cinq régressions initiales ont échoué sur le contenu antérieur : trois égalités UUID,
la collision communale dans le producteur et le regroupement des positions du writer.
La recette humaine générale reste proposée ; cette correction a été vérifiée par les
suites automatisées, sans PostgreSQL, MongoDB, RabbitMQ ou référentiel réel.

Validation complémentaire du 5 décembre 2026 sur cette correction, Node.js 24.11.1 /
pnpm 10.12.4 : construction du package partagé avant les tests, 28 tests ciblés réussis,
compilation complète du workspace réussie et suite ordinaire à 327 réussites / 14
intégrations opt-in ignorées. Aucun service lancé ni dépendance modifiée.
