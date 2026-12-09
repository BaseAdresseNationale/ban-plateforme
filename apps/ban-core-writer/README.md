# Tests du writer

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
