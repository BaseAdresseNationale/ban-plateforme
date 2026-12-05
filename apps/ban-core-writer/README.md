# ban-core-writer

Le writer persiste les objets BAN et prépare leurs documents Mongo. Le démarrage BAL historique
reste inchangé à cet étage ; la publication cohérente par commune relève de Step 19.1.

## Contexte administratif — Step 18.C.2

Le writer consomme `district.administrative-context.updated` sur une file durable distincte et
conserve le contexte complet dans `administrativeContexts` (`_id = districtId`, `revision`).
Il ne consulte pas directement `district_admin.context` ou une source administrative externe.
Les mises à jour conditionnelles empêchent une révision ancienne de remplacer une révision
supérieure. Le document de commune construit à partir d'une BAL reprend également son contexte.
Les exports FULL/DIFF v0.4 conservent leurs représentations.

Le callback `onContextUpdated` du consommateur est rejoué après un doublon pour reprendre une
publication interrompue. Il ne modifie aucun document lookup en place en C.2 ; 19.1 l'utilisera
pour reconstruire et publier une version de commune. La confirmation du stockage Mongo précède
le callback et l'ACK. Les erreurs techniques ont trois reprises différées, puis une quarantaine ;
un échec de publication de reprise laisse l'original réessayable.

Depuis la racine du worktree, avec Node.js/pnpm du manifeste, packages construits et infrastructure
**dédiée** déjà vérifiée :

```sh
# Compilation du writer après génération Prisma et construction des packages
pnpm --filter @ban/ban-core-writer build
# Démarrage du writer sur les destinations explicites de la recette
node apps/ban-core-writer/dist/index.js
```

Configuration utilisée : `PG_URL`, variables `PG_*`, `MONGO_HOST`, `MONGO_PORT`, `MONGO_DB`,
`RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`. Le lancement historique
charge la configuration du projet ; ne pas placer de `.env` personnel dans le worktree de recette.
La file administrative est `ban.writer-administrative-context`, sa reprise a le suffixe `.retry`,
sa quarantaine `.dead-letter`. Le worker admin doit utiliser le même vhost `/`.

Recette humaine, commandes et résultats attendus :
[guide du service administratif](../ban-district-admin/docs/context-review.md).
Parcours proposé non exécuté comme recette humaine ; les tests automatisés sont séparés.

```sh
# Unités du writer sans services
pnpm --filter @ban/ban-core-writer test
# Contrat réel avec ressources jetables et données fictives
RUN_ADMIN_CONTEXT_PIPELINE_TESTS=1 pnpm exec tsx --test tests/contracts/administrative-context.pipeline.mts
```

L'intégration utilise uniquement ses propres conteneurs nommés, labellisés, à stockage tmpfs.
Aucun worker partagé, référentiel réel ni base existante. Voir le guide administratif pour les
images locales requises et les limites de cet étage.
