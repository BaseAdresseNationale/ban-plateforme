# Topologie RabbitMQ

## Collecte des notifications

Le microservice `ban-report` consomme les événements structurés sur l'échange topic
durable `ban.report.events`, clé `report.event.v1`, file durable `ban.report.collect`.
Le sous-chemin pur `@ban/rabbitmq/report` expose leurs noms et le type JSON sans
charger l'environnement ni démarrer de connexion.

Enveloppe : `schemaVersion: 1`, `eventId`, `producer`, `type`, `occurredAt` UTC et
`severity` (`success`, `error`, `warning`, `info`). `cog`, `districtId`, `districtName`,
`revisionId` et `message` sont facultatifs ; une révision réelle exige un COG.
Le producteur conserve le même événement et son identifiant sur chaque reprise.
Un changement d'exception communale produit un événement par COG effectivement
modifié, sans révision BAL inventée. Un appel sans effet ne produit pas d'événement.

Le collecteur persiste avant ACK ; `(producer, eventId)` déduplique les rejeux
identiques et refuse les changements de contenu. Trois reprises passent par
`ban.report.collect.retry`, TTL 30 secondes et retour vers le collecteur ; les
échecs terminaux vont dans `ban.report.collect.failed`. Les événements valides y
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
| Merger | `ban.merger` |
| Writer | `ban.writer` |

Les conventions de queues de retry et de dead-letter sont déjà exposées via `rabbitQueues.retry(service)` et `rabbitQueues.deadLetter(service)`, mais les services ne les utilisent pas encore.

## Routing keys

Le pipeline BAL actuel utilise les routing keys suivantes :

| Routing key | Signification |
| --- | --- |
| `bal.uploaded` | Une BAL a été soumise à la plateforme |
| `bal.parsed` | Le parseur a produit les lignes de la BAL |
| `bal.enriched.beautifier` | Résultat d’enrichissement du beautifier |
| `bal.enriched.target-key` | Résultat d’enrichissement des clés cibles |
| `bal.enriched.old-district` | Résultat d’enrichissement des anciennes communes |
| `bal.enriched.*` | Binding du merger pour tous les résultats d’enrichissement |
| `bal.ready` | Les trois contributions concordent et la BAL fusionnée est prête à être écrite |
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

beautifier
  queue : ban.beautifier
  consomme bal.parsed
  publie bal.enriched.beautifier -> ban.pipeline

target-key
  queue : ban.target-key
  consomme bal.parsed
  publie bal.enriched.target-key -> ban.pipeline

old-district
  queue : ban.old-district
  consomme bal.parsed
  publie bal.enriched.old-district -> ban.pipeline

merger
  queue : ban.merger
  consomme bal.enriched.*
  conserve les contributions dans MongoDB
  publie bal.ready -> ban.pipeline après réception des trois contributions

ban-core-writer
  queue : ban.writer
  consomme bal.ready
```

Le parseur déclare les trois files et leurs liaisons à `bal.parsed` avant de
consommer les dépôts. Les files peuvent donc recevoir des messages même si
les enrichisseurs démarrent plus tard. Une confirmation de publication ne
vérifie pas que les trois liaisons existent encore si elles sont modifiées
pendant l’exploitation.

### Passage à la distribution directe

Sur une installation qui utilise encore `orchestrator`, effectuer ces étapes
avant de rouvrir les dépôts BAL.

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
4. Démarrer les versions mises à jour des trois enrichisseurs et du parseur.
   Dans **Exchanges → ban.pipeline → Bindings**, vérifier que `bal.parsed`
   est lié aux files `ban.beautifier`, `ban.target-key` et `ban.old-district`,
   et que `ban.orchestrator` a disparu des destinations de cette clé. Rouvrir
   ensuite les dépôts.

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

Les services n’implémentent pas encore le flux retry/DLQ. Lorsqu’il sera ajouté, les queues concrètes, bindings, subscriptions, publications et la classification des erreurs devront rester locaux à chaque service.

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
