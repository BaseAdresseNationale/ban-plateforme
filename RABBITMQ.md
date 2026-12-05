# Topologie RabbitMQ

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
| Orchestrator | `ban.orchestrator` |
| Beautifier | `ban.beautifier` |
| Target key | `ban.target-key` |
| Old district | `ban.old-district` |
| Service postal BAL | `ban.postal-code` |
| Contexte administratif | `ban.ban-district-admin` |
| Projection administrative du writer | `ban.writer-administrative-context` |
| Merger | `ban.merger` |
| Writer canonique | `ban.writer` |
| Writer lookup | `ban.lookup-writer` |
| Refresh administratif lookup | `ban.lookup-writer.administrative` |

Les conventions de queues de retry et de dead-letter sont déjà exposées via `rabbitQueues.retry(service)` et `rabbitQueues.deadLetter(service)`, et les parcours target-key, postal et administratif les utilisent avec un retour explicite vers sa file d’entrée. Les autres services hérités restent à raccorder.

## Routing keys

Le pipeline BAL actuel utilise les routing keys suivantes :

| Routing key | Signification |
| --- | --- |
| `bal.uploaded` | Une BAL a été soumise à la plateforme |
| `bal.parsed` | La BAL a été parsée en lignes |
| `bal.enrich` | Les lignes parsées doivent être traitées par les enrichisseurs |
| `bal.enriched.beautifier` | Résultat d’enrichissement du beautifier |
| `bal.enriched.target-key` | Résultat d’enrichissement des clés cibles |
| `bal.enriched.old-district` | Résultat d’enrichissement des anciennes communes |
| `bal.enriched.postal-code` | Codes postaux, libellés et statut postal des lignes BAL |
| `bal.enriched.ban-district-admin` | Contexte administratif disponible pour chaque ligne BAL |
| `district.administrative-context.updated` | Contexte complet et révision monotone vers la projection source du writer |
| `bal.enriched.*` | Binding du merger pour tous les résultats d’enrichissement |
| `bal.ready` | La BAL fusionnée est prête à être écrite |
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

  routes internes /upload-bal et /send-bal
    publient bal.parsed -> ban.pipeline
    payload : { id, rows }

bal-parser
  queue : ban.parser
  consomme bal.uploaded
  publie bal.parsed -> ban.pipeline

orchestrator
  queue : ban.orchestrator
  consomme bal.parsed
  publie bal.enrich -> ban.pipeline

beautifier
  queue : ban.beautifier
  consomme bal.enrich
  publie bal.enriched.beautifier -> ban.pipeline

target-key
  queue : ban.target-key
  consomme bal.enrich
  publie bal.enriched.target-key -> ban.pipeline

old-district
  queue : ban.old-district
  consomme bal.enrich
  publie bal.enriched.old-district -> ban.pipeline

postal-code
  queue : ban.postal-code
  consomme bal.enrich
  publie bal.enriched.postal-code -> ban.pipeline

ban-district-admin
  queue : ban.ban-district-admin
  consomme bal.enrich
  publie bal.enriched.ban-district-admin -> ban.pipeline
  relaie son outbox sur district.administrative-context.updated -> ban.pipeline

merger
  queue : ban.merger
  consomme bal.enriched.*
  publie bal.ready -> ban.pipeline

ban-core-writer
  queue : ban.writer
  consomme bal.ready
  queue administrative : ban.writer-administrative-context
  consomme district.administrative-context.updated
```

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

Les parcours target-key, postal et administratif implémentent leurs flux retry/DLQ et les confirmations mandatory ; voir les guides [target-key](apps/target-key/README.md), [postal](apps/postal-code/ENRICHMENT.md) et [administratif](apps/ban-district-admin/README.md#diffusion-du-contexte). Pour les services hérités encore dépourvus de ce flux, les queues concrètes, bindings, subscriptions, publications et la classification des erreurs devront rester locaux à chaque service.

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

## Enrichissement postal des BAL

`postal-code` consomme `bal.enrich` sur `ban.postal-code` et répond sur
`bal.enriched.postal-code`. Le merger attend cette réponse obligatoire avant `bal.ready` ;
son ancien timeout de publication partielle est supprimé.

Le worker postal utilise des publications confirmées, persistantes et obligatoirement
routées. Ses reprises passent par `ban.postal-code.retry` puis retournent uniquement à
`ban.postal-code` par le dead-letter exchange par défaut et la clé de file dédiée.
Après trois reprises, le message reste dans `ban.postal-code.dead-letter`. Un échec de
publication de reprise/quarantaine conserve l'original à reprendre.

Contrat postal, démarrage et recette fictive :
[enrichissement postal](apps/postal-code/ENRICHMENT.md).


## Diffusion administrative

`ban-district-admin` consomme `bal.enrich`, lit son stockage dédié puis publie
`bal.enriched.ban-district-admin`. L'actualisation du contexte passe par une outbox
transactionnelle et `district.administrative-context.updated` vers la file séparée du writer.
Ses publications exigent persistance, confirmation broker et routage mandatory avant ACK.
Les reprises ont un TTL de 30 secondes et un retour vers la file exacte d'origine, puis une
quarantaine dédiée après trois reprises. Les doublons restent possibles.

La projection Mongo `administrativeContexts` est une source pour la préparation lookup ; elle ne publie pas
en place les documents lookup. Schémas, configuration et limites :
[service administratif](apps/ban-district-admin/README.md#diffusion-du-contexte).


## Publication complète

Le merger attend explicitement les cinq réponses, corrélées par empreinte source, indices et
identités de lignes. Les contributions sont persistées dans Mongo avant ACK ; un redémarrage
ne perd pas les enrichissements reçus. Aucun timeout n’annonce un succès incomplet.
`bal.ready` contient la liste d’achèvement et son empreinte ; le writer lookup la vérifie.

Orchestrator, merger et worker lookup ont chacun des reprises TTL 30 secondes et une quarantaine
après trois reprises, avec publications persistantes, confirmées et mandatory. Un échec de
publication de reprise maintient l’original réessayable. Les doublons restent possibles.
Le worker lookup utilise `ban.lookup-writer` et une file indépendante
`ban.lookup-writer.administrative` pour ne pas voler les événements du writer canonique.
Chaque file a ses suffixes `.retry` et `.dead-letter`.

Le diagnostic du [merger](apps/merger/README.md) distingue reçus, manquants, erreur et publication
`bal.ready`. La visibilité Mongo dépend uniquement du manifeste communal ; voir les
[invariants et procédures](apps/ban-core-writer/src/lookup/publication.md). Les services hérités
beautifier/old-district gardent leurs parcours existants ; une réponse manquante reste visible
comme manque et ne devient jamais un succès par attente.

Le worker postal et le worker administratif doivent être démarrés explicitement : leurs entrées
HTTP/CLI seules ne consomment pas `bal.enrich`. Voir leurs README et le
[démarrage lookup](apps/ban-core-writer/README.md#démarrage).
