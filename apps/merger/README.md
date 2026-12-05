# merger

Le merger persiste et corrèle les cinq contributions obligatoires `beautifier`, `target-key`,
`old-district`, `postal-code` et `ban-district-admin`, puis publie `bal.ready` après confirmation
RabbitMQ. Une attente ne vaut jamais achèvement : aucun timeout ne publie de BAL incomplète.

## Démarrage et configuration

Node.js/pnpm des manifestes et packages construits, Mongo 6/RabbitMQ 3.13 dédiés.
Dans un terminal à la racine du worktree :

```sh
# Construction et démarrage du merger
pnpm --filter @ban/merger build
node apps/merger/dist/index.js
```

Variables : `MONGO_HOST`, `MONGO_PORT`, `MONGO_DB`, `RABBITMQ_HOST`, `RABBITMQ_PORT`,
`RABBITMQ_USER`, `RABBITMQ_PASSWORD` ; `RABBITMQ_VHOST` facultatif (`/`). Le couple
`MONGO_USER`/`MONGO_PASSWORD` active le mode SRV/TLS existant. Aucun `.env` n’est chargé par
ce runtime. Aucun token HTTP. Ne démarrer que sur des destinations explicitement vérifiées.

## Persistance et corrélation

`enrichmentJobs` conserve l’état global ; `enrichmentChunks` stocke séparément les contributions
par blocs de 4 Mio ; `enrichmentCompletions` est écrit seulement après leurs blocs. ACK après
stockage confirmé. Indices de lignes uniques, empreinte source, identité des lignes et métadonnées
doivent correspondre. Une contribution ne remplace que les champs appartenant à son enrichisseur.
Une copie ancienne de la ligne brute ne peut donc pas effacer un résultat postal/administratif.

Le bail de publication permet la reprise après crash. La publication `bal.ready` est persistante,
confirmée et mandatory avant l’état `published` et l’ACK final. Un crash dans cette fenêtre peut
produire un doublon ; le writer est idempotent. Aucun stockage uniquement mémoire dans le runtime.
Les contributions sont conservées pour diagnostic/reprise ; leur purge automatique est hors lot.

Files `ban.merger`, `ban.merger.retry` (TTL 30 s, trois reprises), `ban.merger.dead-letter`.
Les erreurs de routage/publication de reprise maintiennent l’original réessayable. La quarantaine
conserve le service et le corps original ; un conflit de même identifiant ne doit pas être
contourné par modification silencieuse de la source.

## Diagnostic et reprise

Dans le même terminal avec les mêmes variables Mongo :

```sh
# État durable d’un traitement fictif connu
pnpm --filter @ban/merger status -- synthetic-merger
```

`received` et `missing` indiquent les contributeurs reçus/manquants ; `lastError` indique une
reprise de publication échouée. `pending` n’est pas un succès. `readyPublished: true` signifie
uniquement `bal.ready` confirmé, pas publication Mongo. Vérifier ensuite `lookupManifests`.
Si une contribution manque, examiner la file `.retry`/`.dead-letter` du service correspondant
(`ban.postal-code`, `ban.target-key`, `ban.ban-district-admin`, etc.). Corriger la cause et
rejouer le corps original dans sa file d’entrée, identifiant/métadonnées/lignes conservés.
Pour une quarantaine du merger, rejouer son `original` sur `bal.enriched.<service>` ; ne pas
publier l’enveloppe de quarantaine comme une BAL. Conserver l’original de soumission pour les
services hérités sans quarantaine ; ne pas inventer une contribution pour débloquer le traitement.
Aucune nouvelle API de suivi ni mécanisme de réparation des données historiques n’est ajouté.

## Vérification

Recette humaine de publication : [writer](../ban-core-writer/README.md#recette-humaine).
Elle utilise des contributions fictives ; la stack réelle dépend des cinq workers et de leurs
stockages dédiés. Recette de diagnostic proposée : après les quatre premières contributions,
`missing` contient le cinquième service et aucun manifeste n’est visible ; après sa réponse,
`readyPublished` devient vrai. Ce parcours humain de stack n’a pas été exécuté séparément.

```sh
# Unités sans services
pnpm --filter @ban/merger test
# Raccord durable sur Mongo/RabbitMQ jetables, redémarrage et reprise compris
RUN_LOOKUP_WORKFLOW_TESTS=1 pnpm test:lookup:workflow
```

Le test transversal est justifié par la persistance avant ACK et le raccord entre deux runtimes.
Il est explicitement activable et nettoie seulement ses conteneurs nommés/labellisés.
