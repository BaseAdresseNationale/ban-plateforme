# Écriture des BAL

Le writer construit les communes, toponymes et adresses à partir des lignes BAL
enrichies. Si toutes les lignes ont les identifiants nécessaires, il écrit dans
PostgreSQL puis dans MongoDB. Une ligne `numero=99999` requiert les identifiants
de commune et de toponyme, mais pas d'adresse : elle ne doit pas faire perdre
les identifiants du reste du fichier.

Le choix reste global au fichier : une ligne sans identifiant nécessaire impose
un repli vers MongoDB pour toutes les lignes. Ce repli n'est autorisé que si
aucune commune du fichier n'a déjà intégré une BAL avec cycle de vie. Sinon,
`BalLifecycleRegressionError` refuse le dépôt avant toute écriture, pour préserver
la cohérence de l'historique diffusé aux utilisateurs.

Une commune administrative sans toponyme ni adresse n'est pas une preuve d'une
intégration de BAL. Le contrôle recherche les objets courants et historiques,
même inactifs, et la marque `config.balLifecycle` enregistrée lors des nouvelles
intégrations. Le contrôle utilise le code INSEE et les identifiants de commune
fournis. Il ne modifie ni ne réactive les données historiques. Une panne de
lecture de cet état reste une erreur : elle n'autorise jamais le repli.

Les numéros ordinaires sont des entiers de 0 à 99998. Le zéro fourni reste un
zéro. Un numéro vide avec un identifiant d'adresse décrit une adresse sans
numéro ; sa valeur PostgreSQL est `NULL`. Sans identifiant d'adresse, un numéro
vide décrit uniquement un toponyme. La migration additive
`0012_allow_numberless_addresses` rend le numéro nullable dans les tables
courante et historique, sans convertir les zéros existants.

En repli, les clés de regroupement restent internes. Les documents MongoDB
publiés ne contiennent aucun Ban-ID reçu ou calculé, ni dans les références aux
parents, ni dans les objets imbriqués. Le code INSEE et les clés d'interopérabilité
restent disponibles. Le remplacement de la publication s'appuie sur le code INSEE,
afin de fonctionner également quand les identifiants changent.

Les écritures métier appartiennent au writer ; les fonctions de récupération de
`@ban/api` ne sont pas utilisées. PostgreSQL est écrit dans une transaction avec
contrôle des parents actifs et sans réactivation implicite. Des verrous par code
INSEE, pris dans un ordre stable, sérialisent les dépôts jusqu'à la fin de la
publication MongoDB. Une reprise identique ne crée pas de nouvelle version métier.

## Tests unitaires

La suite unitaire simule le client SQL, les collections MongoDB et le broker.
Elle vérifie la construction des objets, la matrice des numéros et identifiants,
les documents réellement transmis aux collections, le refus de régression et
les chemins de succès et d'échec, sans connexion à un service réel :

```sh
# Exécuter uniquement les tests unitaires du writer
pnpm --filter @ban/ban-core-writer test
```

Une erreur de validation ou de persistance est transmise à Rascal par
`ackOrNack(error)`, au lieu d’un acquittement sans erreur. La stratégie de reprise
reste définie dans la configuration du consumer. Le commit PostgreSQL précède
la publication MongoDB : si cette dernière échoue, l'intégration PostgreSQL reste
enregistrée et interdit un futur repli. La publication MongoDB conserve le
remplacement existant sans transaction multi-collections, compatible avec une
instance autonome. Une panne peut donc laisser une publication partielle jusqu'à
la reprise ; aucune atomicité entre les deux bases n'est annoncée.

La commande `test:prisma` reste une intégration explicite : elle charge une
configuration locale et interroge PostgreSQL. Ne pas l’utiliser comme suite
unitaire ni avec une base personnelle ou partagée.

## Interprétation de la sentinelle BAL

Les lignes portant la sentinelle `99999` produisent un toponyme sans adresse,
y compris si un identifiant d'adresse a été fourni. Cet identifiant superflu
n'est pas utilisé ; les identifiants de commune et de toponyme sont conservés.

La classification interne historique de la sentinelle reste testée, mais l'entrée
du writer refuse désormais les numéros hexadécimaux, négatifs, décimaux ou suivis
de texte. Cette validation s'applique aux deux versions BAL avant toute écriture.

## Intégration PostgreSQL isolée

La suite `tests/persistBal.postgres.test.ts` exige une base **neuve et dédiée**
nommée `ban_writer_rules_tmp`, un rôle fictif `bal_test`, une connexion loopback
et le commentaire de base `BAN isolated writer test`. Appliquer les migrations
Prisma avec `?schema=ban`, en utilisant une configuration qui ne charge aucun
`.env` personnel. Les données sont fictives et la suite refuse une base contenant
déjà des communes. Elle installe uniquement le trigger de référence de la fixture
SQL pour contrôler la conservation du numéro dans l'historique.

Dans un terminal à la racine du dépôt, après préparation et contrôle de l'identité
de cette base, fournir sa connexion dans `PG_URL` en mémoire :

```sh
# Vérification des écritures réelles, de l'historique et des imports concurrents
RUN_BAN_WRITER_POSTGRES_TESTS=1 pnpm exec vitest run apps/ban-core-writer/tests/persistBal.postgres.test.ts
```

La suite conserve ses données pour inspection. Détruire seulement la base ou le
conteneur jetable créé pour cet essai ; une nouvelle exécution exige une base
neuve. Elle ne démarre ni RabbitMQ ni MongoDB. Les erreurs et documents MongoDB
sont couverts séparément par les tests unitaires.

## Journal technique et reprise

Le worker réserve chaque identifiant de dépôt et l'empreinte canonique du message
complet dans `ban.writer_deposit`. La sérialisation ordonne les clés par unités
UTF-16, indépendamment de la collation. Elle conserve les clés Unicode exactes,
les valeurs et l'ordre des tableaux. Un rang PostgreSQL croissant est attribué
une seule fois, sous verrou de première réception ; ni UUID, ni date métier ne
donne l'ordre. Réutiliser cet identifiant avec un contenu différent est un refus
avant écriture métier. Le journal ne stocke aucune ligne et ne crée aucun Ban-ID.

Les reçus calculés avec une sérialisation différente requièrent
une transition qualifiée avant reprise ou lecture. Le writer conserve leurs
empreintes stockées.

La migration additive `0020_writer_deposits` doit être appliquée avant le worker.
Son numéro suit les migrations déjà réservées aux autres composants ; celles-ci ne
sont pas nécessaires au writer courant. Les migrations publiées restent intactes.
La réussite PostgreSQL et les rangs des partitions concernées sont enregistrés
**dans la transaction des données**, même pour une décision sans IDs (uniquement
des métadonnées dans ce cas). Le reçu technique ne compte jamais comme intégration
d'une commune. Après commit, une reprise saute les écritures PostgreSQL et
reprend MongoDB. Une reprise ancienne est refusée dès qu'un rang supérieur a été
appliqué à l'une de ses partitions. Les verrous INSEE et identifiants conservent
les contrôles de concurrence et de transfert existants.

`persistBal` accepte un contexte de progression ; le worker le fournit toujours
via `withDeposit`. L'appel direct sans contexte est réservé aux vérifications
isolées de politique métier et n'offre pas de garantie de reprise durable.
