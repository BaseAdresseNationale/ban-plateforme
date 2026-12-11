# Écriture BAN et signalements

Le writer conserve le parcours BAL existant et utilise une consommation
séparée pour les signalements, sans appliquer leurs propositions aux objets BAN.
Le processus habituel démarre également ce consommateur. Un point d'entrée dédié permet
de traiter uniquement les signalements, sans connexion MongoDB obligatoire.

## Coordonnées natives des imports BAL

La Step 18.G.1 conserve les coordonnées WGS84 et les valeurs `x`/`y` natives des
nouveaux imports dans les géométries d'adresses et de toponymes. La projection
native porte un identifiant EPSG et un nom usuel dans `geometry.legalMapProjection`.
Le stockage conserve la précision fournie ; les exports 0.5 arrondissent les degrés
à sept décimales et les mètres à deux. Aucune reprojection n'est effectuée.

Le champ enrichi facultatif `ban_enrich_coordinate_system` déclare explicitement
le référentiel des x/y, par exemple `EPSG:2154`. Il est prioritaire sur les
conventions BAL connues. Hors de ces conventions, une déclaration explicite est
requise ; une paire x/y incomplète ou non numérique est refusée. Les règles
territoriales figurent dans la
[spécification de publication](../ban-core-exporter/specifications/ban-diff/v0.5/specifications/SPECIFICATION_BAN_DIFF_V0.5.md).
Les anciennes coordonnées perdues ne sont pas reconstituées et l'historisation
du stockage reste inchangée.

## Préparer le service

Utiliser Node.js 24 et pnpm 10.12.4. La migration additive `0015_change_reports` est requise,
après les migrations précédentes de la branche. Vérifier la destination PostgreSQL avant
toute migration selon la procédure du package Prisma ; aucun bootstrap ou reset implicite.
Les producteurs et empreintes de tokens sont provisionnés par l'outil de `ban-core-api`.

```sh
# Générer le client Prisma depuis le schéma, sans connexion métier.
pnpm --filter @ban/prisma-client prisma:generate

# Construire les dépendances partagées puis les services.
pnpm build

# Démarrer le seul worker de signalements avec la configuration explicite ci-dessous.
pnpm --filter @ban/ban-core-writer start:reports
```

Le point d'entrée dédié lit directement l'environnement et ne charge aucun fichier `.env`.
Variables requises : `PG_URL`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`,
`RABBITMQ_PASSWORD`. Le vhost utilisé est `/`. Le pool PostgreSQL du package Prisma est
réutilisé ; le worker n'ajoute pas de connexion globale indépendante.

Pour les imports et exports, démarrer également `ban-core-api`, `bal-parser` et
`ban-core-exporter` avec leurs configurations explicites et le même broker/base.
Le lancement de ces services historiques conserve leur configuration habituelle.
Voir les [routes HTTP](../ban-core-api/docs/change-reports/api.md), le
[format CSV](../ban-core-api/docs/change-reports/csv.md) et les
[exports dédiés](../ban-core-exporter/docs/change-reports.md).

## Traitement et reprises

L'API enregistre une demande dans `ban.report_import` ou `ban.report_export`, puis répond
`202`. Le worker relaie les demandes non livrées vers RabbitMQ : il ne marque la livraison
qu'après confirmation persistante et routable. Une publication non routable, par exemple
avant le premier démarrage du parser, laisse la demande disponible pour la prochaine passe.

Le parser publie `report.parsed`. Le writer verrouille le job, valide chaque groupe,
enregistre dans `address_s`, `common_toponym_s` ou `district_s`, puis acquitte le message.
Les erreurs métier sont rapportées par ligne ; une erreur SQL annule la transaction.
Les nouvelles écritures n'utilisent pas les fonctions de recovery des données BAN.

La référence externe est unique par producteur, indépendamment du token. Une nouvelle
livraison identique ne réécrit pas le signalement. Une référence au contenu différent est
une erreur. Les valeurs originales sont conservées dans `submitted_changes` ; `changes`
contient les changements déduits à réception après retrait du contexte inchangé.
La proposition initiale et sa référence sont protégées contre les modifications par SQL.

Les erreurs techniques passent par trois reprises de 30 secondes, puis
`ban.report-writer.dead-letter`. Un échec terminal identifié est enregistré sur le job avant
son acquittement. Si l'état d'erreur ou la quarantaine ne peuvent être confirmés, le message
original reste disponible. Un rejeu administratif reste explicite ; aucune garantie
d'exécution exactement une fois n'est annoncée.

## Réévaluation

Des triggers additifs sur les objets BAN alimentent `ban.report_recheck`, y compris quand
les changements proviennent d'un autre chemin d'écriture. Le worker traite cette file avec
des verrous `SKIP LOCKED` : champs indépendants et traductions non concernées sont préservés.
Une demande satisfaite devient `obsolete` ; une évolution incompatible devient `conflict`.
Les parents doivent être actifs ou proposés en création par le même producteur.
La révision augmente seulement si le statut ou la projection change. Un signalement
obsolète reste fermé ; un nouveau besoin nécessite une nouvelle proposition.

Pour l'historique administratif, les informations explicitement présentes dans
`meta.ban.oldDistrict.id` et `meta.ban.oldDistrict.code` sont exposées comme références
historiques. Aucun `mainId` courant n'est interprété comme une commune historique.

## Projection MongoDB facultative

Par défaut, le point d'entrée dédié fonctionne sans MongoDB. Pour activer la projection,
définir `REPORT_MONGO_ENABLED=true`, `REPORT_MONGO_URL` et `REPORT_MONGO_DB`.
La collection `changeReports` est dédiée aux signalements. Le processus BAL utilise sa
connexion MongoDB existante lorsque le même indicateur est activé.

Les transactions SQL alimentent `ban.report_projection`. Le projecteur effectue un upsert
par identifiant et retire l'entrée de file seulement après succès. Une panne MongoDB
conserve la file et ne supprime aucun document d'adresse, de toponyme ou de commune.
Cette projection peut être momentanément en retard sur PostgreSQL.

## Vérifier

Les suites unitaires n'ouvrent aucun service. Les intégrations ci-dessous créent leurs
propres ressources jetables, liées à des ports loopback aléatoires, puis les nettoient.
Ne pas fournir de configuration personnelle ou de production.

```sh
# Exécuter les tests du writer, du relais et des reprises.
pnpm --filter @ban/ban-core-writer test

# Qualifier migration, fixtures CSV, persistance et réévaluation sur PostgreSQL jetable.
pnpm --filter @ban/ban-core-writer test:reports:postgres

# Après construction : qualifier les quatre services avec PostgreSQL et RabbitMQ jetables.
RUN_REPORT_PIPELINE_TESTS=1 pnpm exec tsx tests/contracts/change-reports.pipeline.mts
```

## Tests de la persistance BAL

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
