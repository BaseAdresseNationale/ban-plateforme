# Exports de signalements

Ce flux possède ses événements propres et utilise la représentation des objets BAN. Il distribue les propositions sans les appliquer
aux objets BAN. Les requêtes HTTP, leur authentification et le suivi figurent dans
`apps/ban-core-api/openapi.yaml`.

## Demander et suivre un export

Avec un token possédant le droit `read`, demander
`GET /api/data/change-reports/full/{dep}` ou
`GET /api/data/change-reports/diff/{dep}`. Plusieurs départements peuvent être séparés
par une virgule, dans une limite de dix départements. Les paramètres `at`, `from`, `to`
ne sont pas acceptés. Une demande acceptée renvoie `202` avec l'identifiant du job.
Le suivi `GET /api/change-reports/exports/{id}` est réservé à sa source propriétaire.

Les statuts techniques sont `pending`, `processing`, `success`, `error`. Le rapport de
succès contient `output`, `stats` et `snapshotAt`. `output` localise le fichier et fournit
sa taille et son empreinte SHA256 ; le client ne reconstruit pas son chemin ni sa clé.

## Format NDJSON

La première ligne porte `meta.note = stream-start`, `format = ban-change-reports`,
`formatVersion = 0.5`, `exportType`, `snapshotAt` et `departments`.
La dernière porte `meta.note = stream-end`, `generatedAt` et les compteurs
`count`, `pending`, `obsolete`, `conflict`. Un export vide conserve ces deux lignes
avec des compteurs nuls. Une erreur de lecture SQL ou de stockage reste un échec.

Chaque ligne objet comprend :

- `type` : `district`, `toponym` ou `address` ;
- `report` : identifiant, source, auteur déclaratif, référence externe, dates, statut et révision ;
- `submission` : la proposition originale importable, avec ses seuls changements demandés ;
- `data` : projection proposée pour FULL ; tableau d'états pour DIFF.

Les événements DIFF sont `toCreate`, `toUpdate`, `toDisable`. Une mise à jour porte
`data: [après proposé, avant courant]` ; création et désactivation portent un seul
état proposé. Un état peut être `null` lorsque l'objet est absent : le statut et
l'opération doivent alors guider le traitement. Le DIFF exprime un écart de proposition,
pas les événements apparus pendant une période. Plusieurs signalements du même objet
peuvent coexister, identifiés par `report.id`.

Tous les statuts sont inclus, pour permettre au consommateur de retirer les propositions
obsolètes et de distinguer les conflits. `report.status` est réévalué dans le snapshot ;
`report.storedStatus` indique la dernière valeur persistée. `revision` est la révision
persistée du signalement, pas une version de l'objet BAN. `report.evaluatedAt` et
`snapshotAt` identifient la projection courante si le worker de réévaluation n'a pas encore
persisté un changement. Les objets et propositions sont lus dans une même transaction
PostgreSQL `REPEATABLE READ READ ONLY`.
Un conflit persistant n'est pas levé par la seule comparaison de l'objet cible : le writer
doit également revalider ses parents. La satisfaction complète de la demande peut toutefois
la rendre obsolète dès le snapshot.

Les créations/modifications sont ordonnées communes, toponymes, adresses ; les propositions
de désactivation suivent l'ordre adresses, toponymes, communes. La lecture est paginée
avec un curseur stable de 500 lignes et respecte la pression des sorties. Les noms
de fichiers commencent par `reports-full` ou `reports-diff` et ne peuvent pas écraser
les fichiers d'une autre tentative. Une reprise après échec de mise à jour du job peut
laisser un fichier complet non référencé ; il n'est pas annoncé comme un succès.

## Représentation commune des objets

La version `0.5` emploie `label` et `alternativeLabels`, ainsi que les coordonnées
par référentiel décrites dans le contrat des exports BAN. `label` vaut `null`
pour une adresse sans libellé propre. Une position conserve son tableau de
coordonnées : WGS84 d'abord, puis les projections fournies, avec `system`,
`systemName`, `x` et `y`. Les degrés sont arrondis à sept décimales, les mètres à deux.

La ligne porte un seul `meta`, à côté de `data`. Il contient les enrichissements
courants au snapshot de génération : `labelAFNOR`, les clés `interop` et, pour une
adresse, `cadastreParcelIds` et les couples `meta.postalRouting`.
`source` et `insee` restent dans le `meta` de chaque état métier. Les enrichissements
ne sont jamais dupliqués dans les états avant/après. Pour une création sans objet
courant, l'AFNOR est calculé depuis le libellé proposé ; les autres enrichissements
absents ne sont pas inventés.

Si la proposition déplace une position, les anciennes coordonnées projetées ne
sont pas recopiées sur cette nouvelle position. Elles sont conservées dans l'état
avant et dans les positions inchangées. Aucune reprojection n'est effectuée.

`submission` reste la soumission originale réimportable, avec le contrat d'entrée
des signalements (`labels`, `labelChanges`, géométries WGS84). Seule la projection
publiée dans `data` prend la représentation commune de sortie. Les événements
`toCreate`, `toUpdate`, `toDisable` gardent leur sens de proposition ; ils ne sont
pas des événements BAN appliqués pendant une période.

## Stockage et reprise

Les variables `EXPORT_STORAGE`, `EXPORT_OUTPUT_DIR` et `EXPORT_S3_*` sont celles de
l'exporteur classique : local, S3 ou les deux. Les objets S3 portent le format
`ban-change-reports`, leur taille est vérifiée après upload et une sortie locale n'est
publiée qu'après la réussite de toutes les destinations requises.

Le writer publie les demandes durables sur `report.export.requested`. Le consommateur
utilise la queue `ban.report-exporter`, trois reprises différées de 30 secondes, puis
`ban.report-exporter.dead-letter`. La republication persistante, routable et confirmée
précède l'acquittement. Un verrou PostgreSQL par job empêche deux générations concurrentes.
Après arrêt du processus, une redélivrance reprend aussi un job resté en `processing`.
Un job déjà réussi n'est pas régénéré. Une correction après épuisement des reprises exige
une nouvelle demande ou un rejeu explicite du message en quarantaine.

## Cadence et déclenchement

Le déclencheur `scripts/report-export-schedule.mjs --scheduled` demande un DIFF chaque
lundi et ajoute un FULL le premier lundi du mois, selon la date civile de Paris.
Il est sans effet les autres jours. Il n'installe aucun ordonnanceur et n'effectue
aucun déploiement. Sur un hôte dont l'ordonnanceur est réglé sur `Europe/Paris`, planifier
son lancement chaque lundi à 03 h. Les secrets doivent être fournis par l'environnement
protégé du service, pas écrits dans la crontab ni dans le dépôt.

Variables : `BAN_REPORT_API_URL`, `BAN_REPORT_TOKEN`, `BAN_REPORT_DEPARTMENTS`.
Le token doit posséder le droit `read`. Les erreurs HTTP, y compris les refus d'accès,
font échouer le déclencheur. Son succès signifie que la demande est acceptée ; le résultat
de génération doit encore être suivi par l'API.

```sh
# Demander les exports prévus pour la date du jour.
node apps/ban-core-exporter/scripts/report-export-schedule.mjs --scheduled

# Demander un FULL à titre explicite sur le périmètre configuré.
node apps/ban-core-exporter/scripts/report-export-schedule.mjs --type full
```

## Vérification PostgreSQL isolée

La suite ordinaire n'ouvre aucune connexion pour le test d'intégration. Le test
`src/reports/generate.postgres.test.ts` exige explicitement
`RUN_REPORT_EXPORT_POSTGRES_TESTS=1` et `REPORT_EXPORT_TEST_URL`. Il vérifie le nom,
l'utilisateur et le port de l'instance jetable dédiée avant toute écriture. Toutes ses
fixtures sont créées dans une transaction annulée ; aucune table existante n'est vidée.
Le schéma BAN et la migration `0015_change_reports` doivent avoir été installés par
la préparation des tests sur cette instance.

```sh
# Après préparation de l'instance jetable et des variables de test explicites.
pnpm --filter @ban/ban-core-exporter test:reports:postgres
```

## Parcours complet isolé

`tests/contracts/change-reports.pipeline.mts` démarre quatre processus compilés
(API, parser, writer de signalements et exporter), ainsi que deux conteneurs PostgreSQL
et RabbitMQ propres au test. Les ports sont éphémères et liés à la boucle locale.
Le test reprend la BAL Cocorico et ses sept signalements, vérifie la réception JSON,
l'obsolescence automatique et le réimport d'un DIFF sous une autre source authentifiée.
Il arrête ses seuls processus et supprime ses seuls conteneurs, volumes et fichiers.
Il exige Node.js 24, Docker, les dépendances installées et un checkout sans `.env` personnel.

```sh
# Compiler les services et leurs dépendances depuis la racine du dépôt.
pnpm build

# Exécuter explicitement le parcours réel sur des ressources créées pour ce test.
RUN_REPORT_PIPELINE_TESTS=1 pnpm exec tsx tests/contracts/change-reports.pipeline.mts
```
