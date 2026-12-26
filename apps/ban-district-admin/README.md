# ban-district-admin

Ce service vérifie la commune avant les quatre autres calculs. Il lit le code
INSEE officiel dans PostgreSQL et joint les informations disponibles, comme
la population ou le département.

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Lignes du CSV"] --> B["ban-district-admin"]
  B -->|Commune vérifiée| C["4 services et merger"]
  B -->|Ban-ID inconnu| Q["Quarantaine"]
  style Q fill:#f59b98,stroke:#ae454c,color:#141d2e
  classDef etape fill:#70acec,stroke:#356ba6,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  class B etape
  class A,C donnee
```

Pour un même Ban-ID, le code officiel `96001` remplace `96002` dans le message. Une
population manquante n’empêche pas l’envoi. Une commune inactive bloque le dépôt.

## Utiliser

Une commande prépare les données de référence dans `district_admin.context`.
Le processus qui écoute RabbitMQ les transmet aux BAL et au cache MongoDB
du writer. Il ne modifie ni les communes dans PostgreSQL, ni leur historique,
ni les exports FULL/DIFF. La mise à jour annuelle du Code officiel géographique
(COG) reste distincte.


Node.js et pnpm aux versions du manifeste, et `PG_URL` fourni explicitement.
Les packages Prisma doivent être générés/construits selon la procédure du projet.
La migration additive `0013_district_administrative_context` passe par le runner Prisma,
jamais au lancement de la commande. Elle ne dépend pas de la migration postale 0012.

```sh
# Compilation de la commande administrative
pnpm --filter @ban/ban-district-admin build
# Identifiant fictif à remplacer par celui d'une commune de recette existante
export DISTRICT_REVIEW_ID='11111111-1111-4111-8111-111111111101'
# Simulation du chargement de référence, sans écriture
pnpm --filter @ban/ban-district-admin district refresh --district "$DISTRICT_REVIEW_ID"
# Application explicite à la seule base dédiée préalablement vérifiée
pnpm --filter @ban/ban-district-admin district refresh --district "$DISTRICT_REVIEW_ID" --apply
# Lecture du seul contexte déjà enregistré
pnpm --filter @ban/ban-district-admin district read --district "$DISTRICT_REVIEW_ID"
```

`refresh` simule par défaut ; seul `--apply` écrit. La lecture `read` n’accède à aucune URL.
Le résultat JSON indique `mode` et `status` : `updated`, `unchanged`, `missing`, `ambiguous`,
`stale` ou `failed`. `unchanged` en mode lecture signifie que le contexte est utilisable.
Les autres statuts donnent un code de sortie non nul, sans erreur SQL ni secret exposés.
Un contexte périmé n’est pas retourné comme utilisable ni supprimé ; la commune n’est jamais
réaffectée/désactivée. L’activité et le COG sont revérifiés en transaction après le chargement.

## Référence et données conservées

Source : JSON de [découpage administratif](https://github.com/datagouv/decoupage-administratif).
Version par défaut **6.0.0**, millésime **2026**, vérifiés le 20 novembre 2026. Les trois URL
`https://unpkg.com/@etalab/decoupage-administratif@6.0.0/data/{communes,departements,regions}.json`
sont versionnées. Aucun référentiel n’est installé comme dépendance ou chargé au démarrage.
Redirections refusées, requêtes limitées à 15 s et fichiers à 20 Mio. Chaque exécution fige
version, millésime et empreintes SHA-256 des trois fichiers dans la provenance enregistrée.
`--reference-sha256 <empreinte>` permet d’exiger l’empreinte annoncée lors d’une simulation.
Une autre version exige `--reference-version <version> --millesime <année>` explicites.

Le contexte contient code/nom/type source, département/région, population et codes postaux
lorsqu’ils existent ; zéro et listes vides sont conservés. Nom administratif et labels BAN
restent distincts ; les codes postaux communaux ne remplacent pas le calcul postal par position.
Un COG absent ou ambigu ne produit aucune écriture ; `--type <type-source>` permet une sélection
exacte explicite. Un type vide ou composé uniquement d’espaces invalide la référence avant
écriture. Le millésime du référentiel n’est pas l’année de chaque statistique source.

## Droits PostgreSQL

Le rôle de service requiert `USAGE` sur `ban` et `district_admin`, `SELECT` sur les colonnes
`id`, `meta`, `isActive` de `ban.district`, et `SELECT/INSERT/UPDATE` sur sa table de contexte. Le worker requiert aussi
`SELECT/INSERT/UPDATE/DELETE` sur `district_admin.outbox` pour verrouiller et livrer les révisions.
Il n’a besoin d’aucun droit `UPDATE` ou `DELETE` sur BAN. La fonction
`district_admin.lock_district(uuid)` lit/verrouille le district sous le rôle de migration :
`SECURITY DEFINER`, `search_path=pg_catalog`, objets qualifiés, aucun SQL dynamique/écriture BAN.
Son `EXECUTE` est retiré à `PUBLIC` ; l’administrateur doit l’accorder explicitement au rôle de
service. Aucun rôle ni droit n’est créé/accordé automatiquement sur une base existante.
Le schéma et la fonction doivent rester possédés par le rôle de migration, pas le rôle de service.

Une déconnexion PostgreSQL au repos signale `district-idle-connection-lost` sur la sortie
d’erreur sans exposer de détails de connexion. Le pool écarte le client défaillant.
Une requête en échec reste une erreur. La commande ne relance aucune écriture.

## Vérifier

Pour `test:postgres`, utilisez une copie de travail dédiée, sans fichier `.env` à la
racine ni dans `packages/prisma-client/`. Le harnais refuse leur présence avant
migration. Préservez vos fichiers locaux dans votre copie habituelle.

```sh
# Suites ordinaires sans services
pnpm --filter @ban/ban-district-admin test
# Contrôle TypeScript après préparation des packages
pnpm --filter @ban/ban-district-admin exec tsc --noEmit
# Intégration PostgreSQL activée sur un conteneur jetable propre au runner
pnpm --filter @ban/ban-district-admin test:postgres
```

Les unités/imports/contrats fonctionnent sans service. L’intégration opt-in crée son seul
conteneur depuis l’image déjà locale `postgis/postgis:17-3.4`, port loopback libre et stockage
éphémère. Elle vérifie identité/base/rôle avant migration et seed, teste le runner et les droits,
le rejeu concurrent, les lectures CLI et la stabilité exacte des objets/exports BAN, puis ne
supprime que son conteneur identifié. Aucune URL de base utilisateur ni donnée réelle utilisée.


## Diffusion du contexte

### Mise en service et reprise

Avant la migration, arrêter les anciennes commandes d’écriture et les relais administratifs.
Vérifier la base et le rôle visés par `PG_URL`. Appliquer toutes les migrations, puis déployer
ensemble la commande et le relais. La migration `0021_admin_context_rejections` exige une
révision explicite dès l’insertion. Une ancienne commande qui l’omet échoue aussi en cas de
conflit sur une commune existante. En cas de retour arrière, suspendre les écritures jusqu’au
retour d’une version compatible. Ne pas rétablir de valeur par défaut.

Si une ancienne commande a écrit entre les deux migrations, comparer les contextes concernés
à la projection et aux sources validées. Un contenu différent sous une même révision exige
une décision explicite et une nouvelle révision contrôlée avant rediffusion. Une simple
réexécution à contenu identique ne répare pas cet écart.

### Livraison et refus

La migration additive `0016_admin_context_delivery` ajoute `revision` et une outbox au stockage
administratif. Les contextes existants y sont inscrits pour leur première diffusion. Une
actualisation appliquée augmente la révision et inscrit sa livraison **dans la même transaction**.
Un rejeu inchangé n'augmente pas la révision et conserve une livraison encore en attente.
L'outbox regroupe les changements successifs d'une commune ; le relais publie son contexte
courant complet, après validation de la provenance. Il retire sa demande seulement après
confirmation RabbitMQ. Une panne peut produire un doublon ; aucune garantie « exactement une
fois ». Plusieurs relais se répartissent les entrées avec `FOR UPDATE SKIP LOCKED`.

Le service reçoit seul `bal.parsed`. Il contrôle toutes les communes avant
d’envoyer la BAL aux quatre autres enrichisseurs. Pour chaque Ban-ID de
commune, il lit le code INSEE officiel dans `ban.district` et le contexte
facultatif dans `district_admin.context`. Il peut ajouter le champ suivant à une ligne de la commune :
`ban_enrich_administrative_context = {districtId,sourceCog,reference,context,contentHash,revision}`.
Il préserve l'enveloppe, les métadonnées et les positions/lignes, puis publie sur
`bal.enriched.ban-district-admin`. Les lignes d'une commune partagent une seule lecture de contexte.
Cette publication unique alimente le merger et les files de `beautifier`,
`target-key`, `old-district` et `postal-code`. Le merger attend cinq contributions.
Le fichier reçu reste intact. Dans le message distribué, `commune_insee` est le
code de la commune active, même si les lignes du CSV indiquent un ancien code
ou des codes différents pour le même Ban-ID. Les calculs postaux et les clés
utilisent donc le même code. Seule la mise à jour du référentiel peut le changer.
Nom/type de commune, département, région, population et provenance sont transmis sans déductions.
Zéro et absence de valeur restent distincts ; les codes postaux communaux ne remplacent pas le
calcul postal géographique.

La réponse administrative est obligatoire, le contexte est facultatif. Le
service retire toujours les valeurs de contexte et les indicateurs internes de
commune principale fournis par le CSV. Sans Ban-ID, il retire les espaces
extérieurs du code et met la lettre des codes corses en majuscule.

| Situation | Résultat |
| --- | --- |
| Aucun Ban-ID de commune fourni | Ligne sans contexte. Le writer vérifie si le repli est permis. |
| Ban-ID mal formé ou code invalide en l’absence de Ban-ID | Entrée invalide. |
| Ban-ID fourni mais inconnu | Quarantaine, détail `district-missing`. |
| Commune inactive | Quarantaine, détail `district-inactive`. |
| Code de la commune absent en base | Quarantaine, détail `district-cog-missing`. |
| Commune active, contexte absent ou lié à un ancien code | Ligne sans contexte. |
| Commune active, contexte à jour | Ligne enrichie avec la révision enregistrée. |

Sur RabbitMQ, le contexte voyage une seule fois par commune, sur l'une de
ses lignes. Dans `bal.ready`, le merger le place sur la première ligne du
même Ban-ID par ordre d’index. Chaque ligne conserve le code INSEE contrôlé.

Le motif historique `context-missing-or-stale` est désormais accompagné du champ
`detail` qui précise la cause, sans indiquer le Ban-ID concerné. Dans un fichier
multicommunal, vérifier chaque commune dans le référentiel. Aucune
contribution partielle ne part en cas de refus. Après correction, renvoyer
le contenu de `original` uniquement dans `ban.ban-district-admin` via l’échange
par défaut. Aucun référentiel n’est téléchargé par le service.

Une erreur SQL/publication déclenche jusqu'à trois reprises différées de 30 secondes, puis la
quarantaine dédiée. Si la publication de reprise ou de quarantaine échoue, l'original reste
réessayable avec NACK/requeue. Les confirmations exigent persistance et routage mandatory ;
les diagnostics ne contiennent ni URI ni erreurs SQL brutes.

Les files `ban.ban-district-admin.retry` et `ban.writer-administrative-context.retry` sont
créées en quorum avec `at-least-once` et `reject-publish`. Après expiration, RabbitMQ conserve
la reprise jusqu’à confirmation du retour dans la file d’entrée. Un doublon reste possible.
Si ces files existent déjà en mode classique, suspendre les nouveaux envois et laisser les
consommateurs terminer les reprises. Vérifier que les compteurs de messages disponibles et
non acquittés sont nuls avant d’arrêter les services et de supprimer uniquement ces deux files
vides. Les services les recréent en quorum à leur redémarrage.

### Diagnostiquer une livraison en attente

Quand le relais refuse un contexte ou sa provenance, il renseigne `rejected_at` dans
`district_admin.outbox` et signale `context-rejected`. Les autres communes continuent
au passage suivant, même après redémarrage. Une panne SQL ou RabbitMQ laisse la demande
réessayable et produit `context-delivery-pending`.

Dans psql, sur la base administrative et avec le rôle vérifiés au préalable, contrôler
les rejets sans afficher les données des communes.

```sql
SELECT count(*) AS rejets, min(rejected_at) AS premier_rejet
FROM district_admin.outbox WHERE rejected_at IS NOT NULL;
```

Après analyse, une nouvelle révision valide remplace le rejet. Pour reprendre à révision
identique après correction du validateur, renseigner dans psql les variables `district_id`
et `revision` de la demande vérifiée. La commande suivante ne change que cette demande.
Attendre une ligne modifiée, puis une livraison confirmée. Si aucune ligne ne correspond,
revérifier l’état courant. Une donnée toujours invalide sera de nouveau isolée.

```sql
UPDATE district_admin.outbox SET rejected_at = NULL
WHERE district_id = :'district_id'::uuid AND revision = :'revision'::bigint
  AND rejected_at IS NOT NULL;
```

Après perte ou restauration de la projection Mongo, vérifier que PostgreSQL contient les
révisions de référence. Suspendre les écritures et le relais. Dans psql, lancé depuis la
racine du dépôt sur la base identifiée, exécuter `\i apps/ban-district-admin/sql/requeue-contexts.sql`.
Le script réinscrit les contextes actifs dont le code commune concorde, sans modifier les
révisions ni les demandes en attente ou rejetées. Relancer le relais et le writer, contrôler
les révisions visibles dans `administrativeContexts` et les rejets avant de reprendre les
écritures. Ce réamorçage est explicite et peut rediffuser toutes les communes éligibles.

### Démarrer le worker

Depuis le répertoire du service compilé, `node dist/index.js` écoute RabbitMQ
et relaie les mises à jour. Pour une opération ponctuelle, utiliser
`node dist/cli.js read --district "$DISTRICT_REVIEW_ID"` ou le script pnpm
`district` décrit plus haut. La commande ponctuelle termine après son résultat.

Depuis la racine du worktree, Node.js/pnpm selon le manifeste, dépendances installées et packages
construits. La migration passe par le runner Prisma sur la destination vérifiée, pas au démarrage.
Fournir explicitement `PG_URL`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`,
`RABBITMQ_PASSWORD` ; `RABBITMQ_VHOST` vaut `/` par défaut. Ne pas utiliser une infrastructure
partagée pour une recette. Le point d'entrée ne charge pas de `.env` ; le pool partagé conserve
le chargement de configuration du projet, donc vérifier l'absence de fichier personnel dans le
worktree isolé. Le writer doit utiliser le même broker/vhost.

`DISTRICT_ADMIN_AMQP_PROTOCOL` accepte `amqp` (par défaut) ou `amqps`. Pour une liaison
distante, utiliser `amqps` avec le port TLS du broker dans `RABBITMQ_PORT` et un certificat
valide pour `RABBITMQ_HOST`, signé par une autorité de confiance. Les autres services
configurent séparément leur propre transport.

```sh
# Compilation locale du service et de ses dépendances préparées
pnpm --filter @ban/ban-district-admin build
# Démarrage explicite du worker et de son relais d'outbox
pnpm --filter @ban/ban-district-admin worker
```

### Projection dans Mongo et publication lookup

`district.administrative-context.updated` transporte le contexte complet et sa révision. Le
writer le conserve dans `administrativeContexts`, identifiée par `_id = districtId`. L'upsert
conditionnel et l'index unique `_id` empêchent un événement ancien/concurrent de rétrograder la
projection. Une même révision avec une empreinte différente est une erreur. Mongo n'accède à
aucune table ou référence administrative externe. Le helper du writer incorpore aussi le contexte
reçu dans le document de commune issu de la BAL.

Cette collection est une **projection source**, distincte des documents publiés pour lookup.
Les notifications ne modifient pas en place les documents lookup existants. La publication lookup
doit utiliser le callback `onContextUpdated` pour préparer et publier une version cohérente
de la commune et de ses objets. Il est appelé après stockage réussi, y compris sur un doublon :
une panne du callback reste ainsi rejouable lorsqu’il est raccordé. Sans consommateur
Lookup configuré, le writer met à jour uniquement la projection source. La révision courante relue est transmise au callback ; la publication
lookup doit également refuser une préparation devenue obsolète en concurrence.

## Recette manuelle du contexte diffusé

Parcours humain fictif : [création, actualisation et observation de Mongo](docs/context-review.md).
**État :** recette proposée, non exécutée comme manipulation humaine. Le contrat automatisé
ci-dessous a été exécuté séparément le 5 décembre 2026 sur ressources jetables.

## Tests automatisés de diffusion

Dans un terminal à la racine du worktree isolé, sans `.env` personnel, avec les versions de Node.js
et de pnpm indiquées dans le manifeste racine (`engines` et `packageManager`).

```sh
# Unités du service, sans connexion ni téléchargement à l'import
pnpm --filter @ban/ban-district-admin test
# Contrats partagés de transport et confirmations RabbitMQ
pnpm --filter @ban/rabbitmq test
# Projection Mongo simulée, concurrence de révisions et reprise du callback
pnpm --filter @ban/ban-core-writer test
# Migration et outbox sur un PostgreSQL jetable possédé par le runner
pnpm --filter @ban/ban-district-admin test:postgres
# Parcours transversal SQL, RabbitMQ, Mongo et BAL, sur trois conteneurs dédiés
RUN_ADMIN_CONTEXT_PIPELINE_TESTS=1 pnpm exec tsx --test tests/contracts/administrative-context.pipeline.mts
```

Le parcours transversal est justifié par les frontières entre stockage administratif,
confirmation broker et écriture Mongo. Il utilise uniquement les images déjà locales
`postgis/postgis:17-3.4`, `rabbitmq:3.13-management`, `mongo:6`, des noms/labels uniques, ports
loopback libres et stockages tmpfs. Les identités sont contrôlées avant migration/écriture et
nettoyage. Il teste le défaut de raccord RabbitMQ, le callback interrompu puis rejoué, les
actualisations successives, la notification ancienne et le transport BAL jusqu'au document de
commune. Les suites ordinaires n'activent pas ces intégrations.
