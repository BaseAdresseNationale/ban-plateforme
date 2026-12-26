# Topologie RabbitMQ

## Conservation des messages avec Docker

Les plans de `scripts/deploy-dev.sh` et `scripts/deploy-prod.sh` utilisent le nom
d’hôte stable `rabbitmq` et le volume `<projet>_rabbitmq_data` monté sur
`/var/lib/rabbitmq`, même avec `BAN_REPORT_ENABLED=0`. Garder le même projet
Compose et le même hôte Docker. Ne jamais utiliser `down -v` sur cette pile.
Les identifiants par défaut de RabbitMQ servent à l’initialisation. Changer les
variables ne remplace pas le mot de passe déjà enregistré.

Avant un arrêt ou un remplacement, suspendre les producteurs, vérifier le
courtier, ses montages et, dans chaque vhost, les messages prêts, non acquittés,
en attente de reprise et en quarantaine. Les lanceurs refusent de supprimer
un conteneur dont le stockage ou le nom d’hôte est incompatible. Pour un ancien
volume anonyme, conserver le conteneur et son identité, sauvegarder les données
et faire valider une vidange ou une migration supervisée avant la bascule.
Aucune copie automatique. Vérifier les comptes après la reprise.

Les deux lanceurs sérialisent `apply` et `down` par nom de projet Compose dans
le même répertoire temporaire (`${TMPDIR:-/tmp}`). Après préparation des images,
ils vérifient à nouveau le projet, l’identité du conteneur et son stockage.
Une apparition, une disparition ou un remplacement du courtier annule la bascule.
Garder un seul hôte de lancement et un répertoire temporaire commun pour le même
projet. Si plusieurs hôtes ou opérateurs peuvent piloter Docker, sérialiser
également les opérations en dehors du lanceur, y compris les commandes manuelles.

Après une interruption brutale, vérifier avec l’exploitation qu’aucun lancement
n’est en cours. Identifier le projet, son courtier et ses volumes avant de
retirer avec `rmdir` uniquement le répertoire vide `ban-deploy-<projet>.lock`
laissé dans le répertoire temporaire. Recontrôler le plan avant de reprendre.

Seuls les messages persistants confirmés et routés vers des files durables
peuvent être conservés ainsi. Avant le premier démarrage du consommateur, les
files peuvent manquer. Le producteur doit garder les événements non confirmés
ou retournés. Surveiller la profondeur et le disque pendant la pause. La
persistance locale ne protège pas de la perte du volume. Les livraisons déjà
enregistrées dans PostgreSQL reprennent avec le consommateur.

Pour vérifier la recréation, dans un terminal à la racine après compilation,
utiliser Docker local avec Compose et l’image `rabbitmq:3-management` déjà présente.

```bash
# Essai isolé de collecte, de retour après expiration et de quarantaine
RUN_BAN_REPORT_RESTART_TESTS=1 pnpm exec tsx apps/ban-report/test/restart.integration.mts
```

Le test crée un projet temporaire avec le seul courtier du plan de production,
le recrée deux fois et vérifie les quatre messages avant de retirer ses ressources.

## Collecte des notifications

Le microservice `ban-report` consomme les événements structurés sur l'échange topic
durable `ban.report.events`, clé `report.event.v1`, file durable `ban.report.collect`.
Le sous-chemin pur `@ban/rabbitmq/report` expose leurs noms et le type JSON sans
charger l'environnement ni démarrer de connexion.

Enveloppe : `schemaVersion: 1`, `eventId`, `producer`, `type`, `occurredAt` UTC et
`severity` (`success`, `error`, `warning`, `info`). `cog`, `districtId`, `districtName`,
`revisionId` et `message` sont facultatifs ; une révision réelle exige un COG.
Le [contrat des événements](apps/ban-report/openapi.yaml) précise les formats
acceptés. Les champs `producer` et `type` commencent par une lettre minuscule et
n’acceptent ensuite que des minuscules ASCII, des chiffres, des points et des
tirets. Le producteur `legacy-http` est réservé à l’adaptateur HTTP de révision.
Le producteur conserve le même événement et son identifiant sur chaque reprise.
Un changement d'exception communale produit un événement par COG effectivement
modifié, sans révision BAL inventée. Un appel sans effet ne produit pas d'événement.

Le collecteur acquitte après persistance ou après transfert confirmé vers
la reprise ou la quarantaine. Un acquittement seul ne prouve donc pas une
écriture en base. Le couple `(producer, eventId)` déduplique les rejeux
identiques et refuse les changements de contenu. Trois reprises passent par
la file quorum `ban.report.collect.retry` avec un TTL de 30 secondes et un
retour au moins une fois vers le collecteur. Si une file classique existe,
[préparer son remplacement](apps/ban-report/README.md#reprises-et-changement-de-type-de-file).
Les échecs terminaux vont dans `ban.report.collect.failed`. Les événements valides y
restent disponibles au rejeu contrôlé, les entrées invalides ne conservent qu'une
raison nettoyée. Confirmer une publication persistante et routable avant de
retirer l'événement de l'outbox productrice. Il n'y a pas de garantie exactement une fois.

Les tests utilisent un vhost et un préfixe dédiés. `BAN_REPORT_NAMESPACE` permet de
changer les noms du collecteur ; `BAN_REPORT_EXCHANGE` choisit l'échange partagé
avec les producteurs. Le runtime exige des destinations explicitement configurées.

Ce document décrit la topologie RabbitMQ/Rascal utilisée par BAN Platform.

La configuration d’exécution est volontairement séparée en deux niveaux :

- `@ban/rabbitmq` expose les primitives de messagerie partagées ;
- chaque microservice conserve sa propre configuration Rascal locale.

Le package `@ban/rabbitmq` n’est pas un framework RabbitMQ. Il ne démarre pas les consumers, ne masque pas `broker.publish()` ou `broker.subscribe()`, ne classe pas automatiquement les erreurs métier et ne charge pas toutes les queues dans toutes les applications.

## RabbitMQ en bref

RabbitMQ est un broker de messages : les services ne s’appellent pas directement, ils publient des messages dans RabbitMQ et d’autres services les consomment plus tard.

```text
service producteur
  publie un message avec une routing key
          │
          ▼
exchange RabbitMQ
  route le message selon les bindings
          │
          ▼
queue RabbitMQ
  stocke le message jusqu’à consommation
          │
          ▼
service consommateur
  traite le message puis ack/nack
```

Les notions principales sont :

- `exchange` : point d’entrée où un service publie un message ;
- `routing key` : clé utilisée pour décrire le message ou l’étape du pipeline ;
- `binding` : règle qui relie un exchange à une queue pour certaines routing keys ;
- `queue` : file d’attente persistante consommée par un service ;
- `subscription` : configuration Rascal qui permet à un service de consommer une queue ;
- `publication` : configuration Rascal qui permet à un service de publier vers un exchange.

Dans BAN Platform, chaque microservice déclare localement ce qu’il publie et consomme, mais partage les mêmes noms d’exchanges, conventions de queues et routing keys via `@ban/rabbitmq`.

## Package partagé

`@ban/rabbitmq` centralise les éléments stables partagés par les services :

- les noms d’exchanges via `rabbitExchanges` ;
- les déclarations d’exchanges via `exchangesConfig` ;
- les conventions de nommage des queues via `rabbitQueues` ;
- les routing keys via `routingKeys` ;
- la configuration de connexion via `connectionConfig` ;
- les options communes de durabilité et de publication ;
- les primitives de retry et de dead-letter ;
- les types Rascal partagés ;
- les classes d’erreurs de message.

Les microservices importent ces primitives et assemblent leur configuration Rascal locale avec des objets TypeScript explicites et de simples spreads.

## Types des messages BAL

Les [types partagés](packages/rabbitmq/src/bal-types.ts) décrivent les données
consommées par le parser, les enrichisseurs, le merger et le writer :

- `BalCsvRow` : cellules textuelles, avec les listes de champs supplémentaires
  produites par Papa Parse lorsque les lignes dépassent les en-têtes ;
- `BalRow` : champs connus d’une ligne et enrichissements supplémentaires de
  type `unknown`, à vérifier avant de les utiliser ;
- `BalMessage` : identifiant `id`, lignes `rows` et métadonnées facultatives `meta`.

Ces types vérifient les échanges à la compilation. Ils ne valident pas à eux
seuls un message reçu : les contrôles d’entrée et les schémas de persistance
restent nécessaires.

## Exchanges

Les exchanges partagés sont :

| Clé | Exchange | Type | Rôle actuel |
| --- | --- | --- | --- |
| `commands` | `ban.commands` | `topic` | Réservé aux commandes |
| `pipeline` | `ban.pipeline` | `topic` | Pipeline de traitement BAL actuel |
| `events` | `ban.events` | `topic` | Réservé aux événements métier |
| `retry` | `ban.retry` | `topic` | Réservé au routage des retry |
| `deadLetter` | `ban.dead-letter` | `topic` | Réservé au routage dead-letter |

Les microservices utilisent actuellement `ban.pipeline`.

## Queues

Les queues de service suivent la convention `ban.<service>` :

| Service | Queue |
| --- | --- |
| API vers parser | `ban.parser` |
| Parser | `ban.parser` |
| Beautifier | `ban.beautifier` |
| Target key | `ban.target-key` |
| Old district | `ban.old-district` |
| Postal code | `ban.postal-code` |
| Contexte administratif | `ban.ban-district-admin` |
| Projection administrative du writer | `ban.writer-administrative-context` |
| Merger | `ban.merger` |
| Writer | `ban.writer` |

Les conventions de queues de retry et de dead-letter sont déjà exposées via `rabbitQueues.retry(service)` et `rabbitQueues.deadLetter(service)`, et le parcours administratif les utilise avec un retour explicite vers sa file d’entrée. Les autres services hérités restent à raccorder.

## Routing keys

Le pipeline BAL actuel utilise les routing keys suivantes :

| Routing key | Signification |
| --- | --- |
| `bal.uploaded` | Une BAL a été soumise à la plateforme |
| `bal.parsed` | Le parseur a produit les lignes de la BAL |
| `bal.enriched.beautifier` | Résultat d’enrichissement du beautifier |
| `bal.enriched.target-key` | Résultat d’enrichissement des clés cibles |
| `bal.enriched.old-district` | Résultat d’enrichissement des anciennes communes |
| `bal.enriched.postal-code` | Résultat d’enrichissement postal |
| `bal.enriched.ban-district-admin` | BAL contrôlée avec code INSEE de référence et contexte facultatif |
| `district.administrative-context.updated` | Contexte complet et révision monotone vers la projection source du writer |
| `bal.enriched.*` | Binding du merger pour tous les résultats d’enrichissement |
| `bal.ready` | Les cinq contributions concordent et la BAL fusionnée est prête à être écrite |
| `bal.lookup.accepted` | Le writer a accepté la BAL et publié les objets BAN avant la projection Lookup V1 |
| `export.requested` | Une demande d’export FULL ou DIFF doit être traitée |
| `export.completed` | Une demande d’export s’est terminée avec succès |
| `export.failed` | Une demande d’export a échoué |

Le préfixe `bal.*` est conservé pour les routing keys, car il décrit le pipeline métier. Le namespace d’infrastructure RabbitMQ est porté par les exchanges et queues `ban.*`.

## Flux actuel

```text
ban-core-api
  routes /bal/file et /bal/text
    publient bal.uploaded -> ban.pipeline
    payload : { id, payload, filename }

bal-parser
  queue : ban.parser
  consomme bal.uploaded
  publie bal.parsed -> ban.pipeline avec confirmation
  payload : { id, rows }

ban-district-admin
  queue : ban.ban-district-admin
  consomme bal.parsed
  publie bal.enriched.ban-district-admin -> ban.pipeline

beautifier
  queue : ban.beautifier
  consomme bal.enriched.ban-district-admin
  publie bal.enriched.beautifier -> ban.pipeline

target-key
  queue : ban.target-key
  consomme bal.enriched.ban-district-admin
  publie bal.enriched.target-key -> ban.pipeline

old-district
  queue : ban.old-district
  consomme bal.enriched.ban-district-admin
  publie bal.enriched.old-district -> ban.pipeline

postal-code
  queue : ban.postal-code
  consomme bal.enriched.ban-district-admin
  publie bal.enriched.postal-code -> ban.pipeline

merger
  queue : ban.merger
  consomme bal.enriched.*
  conserve les contributions dans MongoDB
  publie bal.ready -> ban.pipeline après réception des cinq contributions

ban-core-writer
  queue : ban.writer
  consomme bal.ready
```

Le parseur déclare la file administrative avant de consommer les dépôts.
Le service administratif déclare les quatre files suivantes et la file de
fusion avant sa première lecture. Sa réponse unique est distribuée aux cinq
destinations. Les services peuvent ainsi démarrer dans un ordre différent.
La confirmation obligatoire ne détecte pas la perte d’une liaison particulière
tant qu’une autre destination reçoit encore le message.

### Passage à la distribution directe

Si le relais `orchestrator` est encore installé, le vider avec les anciennes
versions avant de passer directement aux cinq enrichisseurs. Sinon, aller
directement à la procédure suivante. Garder les dépôts suspendus.

1. Suspendre les nouveaux dépôts. Dans l’interface de gestion RabbitMQ, ouvrir
   **Queues and Streams**, puis `ban.parser` dans le vhost du pipeline. Laisser
   les anciens parseurs traiter les messages. Attendre **Ready = 0** et
   **Unacked = 0**, puis arrêter les anciens parseurs.
2. Laisser `orchestrator` tourner pendant qu’il termine le transfert aux
   enrichisseurs. Ouvrir `ban.orchestrator` et attendre **Ready = 0** et
   **Unacked = 0**, puis arrêter le service. Si la file reste occupée, résoudre
   le blocage avec le relais encore en service.
3. Sur la page de `ban.orchestrator`, ouvrir **Bindings**. Sur la ligne dont
   la source est `ban.pipeline` et la clé de routage est `bal.parsed`, cliquer
   sur **Unbind**. Vérifier que la ligne a disparu. Cette action conserve la
   file et retire la liaison seule. Tant que la liaison est présente,
   RabbitMQ continue à livrer dans cette file même si le service est arrêté.
4. Vérifier la disparition de cette destination dans **Exchanges →
   ban.pipeline → Bindings**. Continuer ci-dessous sans redémarrer le relais.

### Modifier le nombre d’enrichisseurs

Le `merger` attend une réponse de chaque service prévu. Si l’un des services
s’arrête, les autres réponses restent en attente. Si un ancien `merger`
reçoit le dépôt, il risque au contraire de le publier trop tôt.

Pour ajouter ou retirer un service, comparer les listes de contributions
attendues avant et après le changement. Vérifier les files, les liaisons,
les reprises et la lecture des reçus déjà enregistrés. Terminer les dépôts
en cours avec leur version d’origine avant de changer de configuration.
Ne jamais lancer les deux versions sur les mêmes files ou la même base.

#### Passage de trois à cinq enrichisseurs

Cet exemple ajoute le contrôle administratif et le calcul postal.
Pour une autre évolution, adapter les noms des services et des files aux
deux versions concernées. Confirmer le nombre de réponses sur un dépôt
fictif avant de rouvrir les entrées.

1. Suspendre les dépôts BAL. Laisser le parseur, les trois enrichisseurs et le
   merger terminer avec le writer de la même génération. Geler les mises à jour
   du référentiel pendant la vidange. Vérifier dans RabbitMQ que `ban.parser`, `ban.beautifier`,
   `ban.target-key`, `ban.old-district`, `ban.merger`, `ban.writer` et
   `ban.writer.retry.v1` sont à zéro en `Ready`
   et `Unacked`. Vérifier dans la base MongoDB du merger que `balMergerDeposits`
   ne contient plus de reçu `pending`. Résoudre les dépôts incomplets avec
   les services actuels avant la bascule. Vérifier aussi les files de reprise
   et traiter les messages en quarantaine avant tout rejeu. Ne pas purger les files.
2. Arrêter les anciens consommateurs et le parseur. Vérifier aussi les files
   postale et administrative si elles ont servi à des essais. Dans RabbitMQ,
   ouvrir **Queues and Streams → nom de la file → Bindings**. Sur les files
   `ban.beautifier`, `ban.target-key`, `ban.old-district` et `ban.postal-code`,
   utiliser **Unbind** pour chaque ancienne liaison depuis `ban.pipeline` avec
   la clé `bal.parsed`. Retirer aussi les anciennes liaisons `bal.enrich` de
   ces quatre files et de la file administrative si présentes. Conserver les files.
3. Démarrer les versions compatibles du writer, du merger, des quatre services
   en aval, de `ban-district-admin` et du parseur. Dans **Exchanges →
   ban.pipeline → Bindings**, contrôler les destinations suivantes.
   - `bal.parsed` alimente uniquement `ban.ban-district-admin`.
   - `bal.enriched.ban-district-admin` alimente les quatre files en aval.
   - `bal.enriched.*` alimente `ban.merger`, y compris la réponse administrative.
4. Déposer une BAL fictive avec un Ban-ID actif et un ancien code INSEE.
   Vérifier les cinq contributions et la publication avec le code en base,
   puis rouvrir les dépôts et les mises à jour du référentiel. Un Ban-ID inconnu, une commune inactive ou un
   code absent en base entraîne la quarantaine avant la distribution.
   Sans Ban-ID de commune, le repli utilise le code du CSV. Le contexte est
   facultatif. Une panne de lecture déclenche les reprises. Le merger sait
   toujours nettoyer les anciens reçus publiés à trois contributions.

### Retour arrière après réception d’une BAL

Vérifier la compatibilité des reçus avant tout retour arrière. Dans cet
exemple, l’ancien `merger` peut terminer dès trois réponses et nettoyer
seulement trois corps GridFS. Suspendre les dépôts et vider à nouveau toute la chaîne,
y compris la reprise du writer, avec la version à cinq contributions. Dans
`mongosh`, connecté à la base dédiée du merger, vérifier les deux compteurs.

```js
// Fusions encore en cours
db.balMergerDeposits.countDocuments({status: 'pending'})
// Reçus publiés dont le nettoyage reste à confirmer
db.balMergerDeposits.countDocuments({status: 'published', cleaned: {$ne: true}})
```

Tant que l’un des compteurs est non nul, conserver le merger compatible,
attendre les échéances de rétention et traiter les échecs. Si la vidange
est impossible, maintenir les dépôts suspendus. Ne pas purger les reçus.
Après arrêt complet, rétablir les liaisons et les services de la version
précédente ensemble. Ne jamais lui rejouer de message de la nouvelle chaîne.
Réactiver la mise à jour du référentiel une fois la bascule contrôlée.

## Flux des exports asynchrones

Les exports FULL et DIFF utilisent un flux de commande séparé du pipeline BAL.

```text
ban-core-api
  cree ban.job_status en pending
  publie export.requested -> ban.commands

ban-core-exporter
  queue : ban.exporter
  consomme export.requested depuis ban.commands
  genere le fichier NDJSON
  stocke le fichier localement ou sur S3
  met a jour ban.job_status
  publie export.completed ou export.failed -> ban.events

ban-core-api
  expose GET {API_BASE_URL}/api/reports/exports/{token}
  lit ban.job_status pour retourner le rapport courant
```

Le message `export.requested` contient :

- `token` : identifiant de suivi de la demande ;
- `exportType` : `full` ou `diff` ;
- `params` : départements, types de données, éventuels filtres UUID internes et dates de sélection (`at` pour FULL ; `from` et `to` pour DIFF).

Le service `ban-core-exporter` publie ensuite :

- `export.completed` avec le rapport d’export ;
- `export.failed` avec le message d’erreur.

Les fichiers générés sont stockés selon la configuration du service exporter :

- `EXPORT_STORAGE=s3` avec les variables `EXPORT_S3_*` pour un stockage S3 ou RustFS ;
- `EXPORT_STORAGE=local` pour conserver uniquement le fichier local en développement.

## Responsabilité locale des services

Chaque service conserve sa configuration Rascal locale dans `src/rabbitmq.config.ts`.

Cette configuration locale porte :

- le nom de la queue du service ;
- les bindings ;
- les publications ;
- les subscriptions ;
- le `prefetch` ;
- la future stratégie de recovery ;
- les futures queues de retry/dead-letter lorsque le service en aura besoin.

Ce découpage garde chaque service lisible tout en évitant la duplication des paramètres de connexion, des exchanges, des conventions de queues et des routing keys.

Le consumer `old-district` acquitte un message seulement après son enrichissement
et sa publication. Une erreur de coordonnées, de recherche Gazetteer ou de
publication est transmise à Rascal par `ackOrNack(error)`, sans acquittement de
succès. Les cellules de coordonnées absentes conservent leur traitement sans
recherche Gazetteer. La stratégie de reprise reste celle de la subscription ;
ce signalement ne constitue pas un flux retry/dead-letter.

## État du retry et de la dead-letter

`@ban/rabbitmq` expose déjà les primitives nécessaires au retry et à la dead-letter :

- `rabbitExchanges.retry` ;
- `rabbitExchanges.deadLetter` ;
- `retryPolicy` ;
- `retryQueueOptions` ;
- `deadLetterQueueOptions` ;
- `RetryableMessageError` ;
- `FatalMessageError`.

Le parcours administratif implémente son flux retry/DLQ et les confirmations mandatory ; voir son [contrat et sa recette](apps/ban-district-admin/README.md#diffusion-du-contexte). Pour les services hérités encore dépourvus de ce flux, les queues concrètes, bindings, subscriptions, publications et la classification des erreurs devront rester locaux à chaque service.

## Conventions Rascal

Les publications et subscriptions sont déclarées dans le vhost du service. Rascal 20 accepte cette forme et la normalise au démarrage en leur ajoutant le vhost correspondant :

```ts
export const rabbitmqConfig = {
  vhosts: {
    '/': {
      connection: connectionConfig,
      exchanges: {
        [rabbitExchanges.pipeline]: exchangesConfig.pipeline,
      },
      queues: {
        [queueName]: {
          assert: true,
          options: queueOptions,
        },
      },
      bindings,
      publications,
      subscriptions,
    },
  },
};
```

Cette convention évite de dépendre des valeurs implicites de Rascal au niveau racine et garantit que les publications résolvent correctement leur vhost. Les exchanges, queues et bindings sont déclarés sous forme d’objets indexés par nom, également supportée par Rascal.

## Notes de migration

Le projet utilisait auparavant :

- l’exchange `bal.events` ;
- des queues nommées `<service>.in`.

La topologie actuelle utilise :

- l’exchange `ban.pipeline` ;
- des queues nommées `ban.<service>`.

Si une instance RabbitMQ locale contient encore les anciennes queues, elles peuvent rester présentes sans être consommées. Les services actifs déclarent et consomment désormais la topologie `ban.*`.

### Reprises propres au writer

Le writer réserve son budget dans le journal technique PostgreSQL. Il utilise
les nouvelles files `ban.writer.retry.v1` (quorum) et
`ban.writer.quarantine.v1`, sans changer `ban.writer`. L'attente a un TTL de
30 secondes et un retour **au writer seulement**, via l'échange par défaut.
Le dead-lettering quorum `at-least-once`, avec `reject-publish`, conserve les
messages en attente lorsque la cible est indisponible. RabbitMQ 3.10+ et le
feature flag `stream_queue` sont requis ; contrôler les politiques opérateur.
Le budget porte sur trois réessais applicatifs, distincts des doublons de
livraison. Les transferts sont persistants, mandatory et confirmés avant ACK ;
un échec conserve l'original puis le remet en file après temporisation.
Voir [le fonctionnement du writer](apps/ban-core-writer/README.md).

## Diffusion administrative

`ban-district-admin` consomme `bal.parsed`, lit son stockage dédié puis publie
`bal.enriched.ban-district-admin`. L'actualisation du contexte passe par une outbox
transactionnelle et `district.administrative-context.updated` vers la file séparée du writer.
Ses publications exigent persistance, confirmation broker et routage mandatory avant ACK.
Les reprises ont un TTL de 30 secondes et un retour vers la file exacte d'origine, puis une
quarantaine dédiée après trois reprises. Les doublons restent possibles.

La projection Mongo `administrativeContexts` est une source pour la préparation lookup ; elle ne publie pas
en place les documents lookup. Schémas, configuration et limites :
[service administratif](apps/ban-district-admin/README.md#diffusion-du-contexte).
