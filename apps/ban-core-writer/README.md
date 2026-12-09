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
