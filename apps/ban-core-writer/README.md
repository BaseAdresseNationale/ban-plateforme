# Écriture des BAL

Le writer construit les communes, toponymes et adresses à partir des lignes BAL
enrichies. Si toutes les lignes ont les identifiants nécessaires, il écrit dans
PostgreSQL puis dans MongoDB. Une ligne `numero=99999` requiert les identifiants
de commune et de toponyme, mais pas d'adresse : elle ne doit pas faire perdre
les identifiants du reste du fichier.

Une ligne ordinaire numérotée sans identifiant d'adresse, ou une ligne sans
identifiant de commune ou de toponyme, conserve le repli du fichier entier vers
MongoDB avec des identifiants calculés. Ce contrôle ne valide pas à lui seul le
format BAL et ne répare aucune donnée déjà enregistrée.

## Tests unitaires

La suite unitaire simule les écritures PostgreSQL et MongoDB ainsi que le broker.
Elle vérifie la construction des objets BAL, les fichiers mixtes avec toponymes
sans adresse, les positions multiples et les chemins de succès et d'échec,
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

Les lignes portant la sentinelle `99999` produisent un toponyme sans adresse,
y compris si un identifiant d'adresse a été fourni. Cet identifiant superflu
n'est pas utilisé ; les identifiants de commune et de toponyme sont conservés.

La comparaison du numéro à la sentinelle `99999` utilise explicitement la base
16 pour un préfixe hexadécimal `0x` ou `0X`, et la base 10 sinon, après les
éventuels espaces et signe. Elle conserve ainsi le comportement historique
de `parseInt` sans base, y compris les suffixes non numériques ignorés.
Ce choix conserve la classification des numéros ; il ne constitue pas une
validation des formats de numéros acceptables, qui relève d'un changement distinct.
