# ban-core-writer

Le writer persiste les objets BAN et prépare leurs documents Mongo. Le démarrage BAL historique
reste inchangé ; la publication cohérente par commune nécessite une coordination distincte.

## Contexte administratif

Le writer consomme `district.administrative-context.updated` sur une file durable distincte et
conserve le contexte complet dans `administrativeContexts` (`_id = districtId`, `revision`).
Il ne consulte pas directement `district_admin.context` ou une source administrative externe.
Les mises à jour conditionnelles empêchent une révision ancienne de remplacer une révision
supérieure. La commune issue de la BAL reprend le contexte seulement si la ligne contient
`ban_enrich_administrative_context`. Dans le parcours à trois enrichisseurs, le parseur
publie sur `bal.parsed` et l’enrichisseur administratif écoute la route de test `bal.enrich`.
Une BAL standard peut donc produire une commune sans ce contexte.
Les exports FULL/DIFF v0.4 conservent leurs représentations.

Le writer confirme le stockage Mongo avant d’appeler `onContextUpdated`, puis acquitte le
message. Par défaut ce callback ne fait rien. Un doublon déclenche à nouveau le callback,
mais seule une publication Lookup raccordée peut alors reconstruire une version de commune.
Après trois reprises différées, les erreurs techniques conduisent en quarantaine.
Si le transfert échoue, le message original reste réessayable.
En cas de perte du cache Mongo, suivre la [procédure de rediffusion](../ban-district-admin/README.md#diagnostiquer-une-livraison-en-attente).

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

## Tests du writer

La suite unitaire simule les écritures PostgreSQL et MongoDB ainsi que le broker.
Elle vérifie la construction des objets BAL et les chemins de succès et d’échec,
sans connexion à un service réel :

```sh
# Exécuter uniquement les tests unitaires du writer
pnpm --filter @ban/ban-core-writer test
```

Une erreur de validation ou de persistance est transmise à Rascal par
`ackOrNack(error)`, au lieu d’un acquittement sans erreur. La stratégie de reprise
reste définie dans la configuration du consumer ; ces tests ne garantissent pas
l’atomicité d’une écriture couvrant les deux bases.

La commande `test:prisma` reste une intégration explicite : elle charge une
configuration locale et interroge PostgreSQL. Ne pas l’utiliser comme suite
unitaire ni avec une base personnelle ou partagée.

## Interprétation de la sentinelle BAL

La comparaison du numéro à la sentinelle `99999` utilise explicitement la base
16 pour un préfixe hexadécimal `0x` ou `0X`, et la base 10 sinon, après les
éventuels espaces et signe. Elle conserve ainsi le comportement historique
de `parseInt` sans base, y compris les suffixes non numériques ignorés.
Ce choix préserve la sélection des objets et des écritures ; il ne constitue
pas une validation des formats
de numéros acceptables, qui relève d’un changement distinct.
