# orchestrator

L’orchestrator conserve le fanout `bal.parsed` → `bal.enrich`. Il préserve les métadonnées,
valide les indices de lignes, canonise en minuscules les trois UUID BAN valides sur une copie
des lignes selon ID-Fix, puis ajoute une empreinte source déterministe commune aux cinq
enrichisseurs. Il ne crée pas d’horodatage volatil : redélivrer le même message produit la
même requête target-key. Les champs enrichis ne font pas partie de cette empreinte source. Les clés d’interop et alias
legacy ne sont jamais normalisés par cette opération.

Node.js/pnpm des manifestes et packages construits, RabbitMQ dédié. Dans un terminal à la racine :

```sh
# Construction et démarrage de l’orchestrator
pnpm --filter @ban/orchestrator build
node apps/orchestrator/dist/index.js
```

Variables : `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, et
`RABBITMQ_VHOST` facultatif (`/`). Aucun `.env` chargé par ce runtime, aucun token HTTP.
Les cinq files enrichisseurs doivent être déclarées par leurs workers avant l’envoi.
La publication persistante/confirmée/mandatory précède l’ACK. `ban.orchestrator.retry`
retourne à `ban.orchestrator` après 30 s ; trois reprises puis `ban.orchestrator.dead-letter`.
Une panne de publication de reprise laisse l’original réessayable. Le routage mandatory garantit
au moins une destination ; le merger vérifie séparément les cinq réponses requises.

Les nouveaux imports ne créent ni broker, ni socket, ni chargement de configuration globale.
La logique métier des enrichissements reste dans chacun de leurs microservices.

```sh
# Unités de stabilité du rejeu et de gestion des confirmations
pnpm --filter @ban/orchestrator test
```

Recette humaine de publication à ce stade : [writer](../ban-core-writer/README.md#recette-humaine).
La qualification complète depuis CSV doit aussi exercer les enrichisseurs réels et la lecture HTTP ;
une simple requête fanout confirmée ne prouve pas que le traitement est terminé.
