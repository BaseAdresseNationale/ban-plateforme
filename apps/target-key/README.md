# target-key

Ce service enrichit les lignes BAL normalisées avec leurs clés de ciblage avant
publication sur RabbitMQ. Les libellés internes `voie_nom` sont déjà adaptés par
bal-parser, quel que soit le format CSV d'origine.

La clé d'interopérabilité dépréciée conserve la composition historique lorsque
le code commune, `id_voie` et le numéro sont disponibles, avec le suffixe normalisé.
Sinon, une `cle_interop` fournie est conservée. Quand ces informations manquent,
notamment sur une BAL 1.5, aucune clé legacy n'est inventée à partir de valeurs
`undefined`. Les clés de ciblage habituelles restent calculées.

Depuis la racine du dépôt, après installation des dépendances verrouillées et
compilation des packages utilisés :

```sh
pnpm --filter @ban/target-key test
pnpm --filter @ban/target-key build
pnpm --filter @ban/target-key typecheck
```

Les tests ne nécessitent ni broker ni base de données. Le démarrage réel utilise
la configuration du [guide RabbitMQ](../../RABBITMQ.md).
