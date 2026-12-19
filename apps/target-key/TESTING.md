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
`service.integration.test.ts` utilise le consommateur réel et vérifie les
confirmations, la quarantaine et le retour différé. Pour le cas d'indisponibilité,
la file de destination est absente pendant l'expiration puis créée. Le test
contrôle le corps et le compteur après retour, ainsi que l'en-tête d'expiration.
Dans le broker jetable, le TTL est de 100 ms et le délai de confirmation du worker
interne de transfert est de 1 s pour accélérer la recette.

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
