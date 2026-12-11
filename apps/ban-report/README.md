# BAN Report

Microservice de collecte durable des événements de révision BAL et des événements
opérationnels, et de consultation des alertes de révision. Les interfaces internes sont protégées ; `ban-core-api` expose
l'[API publique](../ban-core-api/src/routes/alerts/openapi.yaml).

## Démarrer

Utiliser Node.js et pnpm selon les manifestes. Depuis un terminal à la racine,
sur une base PostgreSQL **jetable dédiée**, préparer le schéma BAN puis appliquer
la migration additive `0017_ban_report_events`. Aucun exécutable ne charge `.env`
ni ne lance de migration. La génération Prisma ne se connecte pas à la base.

```sh
# Installation figée et construction des dépendances internes
pnpm install --frozen-lockfile
pnpm db:generate
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/ban-report build
```

Renseigner explicitement `PG_URL` et `BAN_REPORT_INTERNAL_TOKEN` dans le terminal,
avec les valeurs de votre environnement isolé ; ne pas réutiliser de secret réel.
Le [modèle](.env.example) décrit les variables. Le rôle du service nécessite
`USAGE` sur `ban`/`ban_report`, `SELECT, INSERT` sur `ban_report.event` et `SELECT, INSERT`
sur `ban.revisions`. Ne pas accorder ces droits sur une base existante pour une recette.

```sh
# Démarrage du serveur interne sur loopback et port libre
pnpm --filter @ban/ban-report dev
```

L'URL est affichée au démarrage. Pour le worker, dans un autre terminal à la racine,
conserver `PG_URL`/`BAN_REPORT_INTERNAL_TOKEN` et fournir les paramètres explicites
du RabbitMQ dédié (`RABBITMQ_HOST`, `PORT`, `USER`, `PASSWORD`, `VHOST`, préfixés
`RABBITMQ_`). Aucun serveur HTTP n'est lancé par le worker.

```sh
# Démarrage du consommateur d'événements
pnpm --filter @ban/ban-report worker
```

Pour la façade publique, fournir à `ban-core-api` `BAN_REPORT_URL` (URL interne
affichée), `BAN_REPORT_INTERNAL_TOKEN` et `BAN_API_AUTHORIZED_TOKENS` (jetons clients
de 36 caractères séparés par des virgules). Le jeton interne est différent des
jetons clients. Sans URL configurée, les routes d'alertes ne sont pas montées.
Le runtime historique de `ban-core-api` demande aussi ses propres destinations
PostgreSQL/RabbitMQ : ne pas lancer sa configuration globale partagée.

## Contrats et garanties

- [OpenAPI interne](openapi.yaml), [OpenAPI publique](../ban-core-api/src/routes/alerts/openapi.yaml).
- RabbitMQ : échange topic durable `ban.report.events`, clé `report.event.v1`,
  file durable `ban.report.collect`. Les constantes et le type JSON sont dans
  `@ban/rabbitmq/report`, importable sans environnement ni connexion.
- Identité `(producer, eventId)` : un rejeu identique conserve le même identifiant ;
  un contenu différent est refusé. Ne pas dédupliquer par la seule révision BAL.
- Journal `ban_report.event` et projection `ban.revisions` dans une même transaction.
  Aucune projection de révision pour un événement opérationnel sans `revisionId`.
- ACK après persistance. Panne transitoire : trois reprises par file TTL de 30 s,
  puis échec terminal dans `ban.report.collect.failed`. Une publication de reprise
  échouée reste non acquittée. Aucun message d'erreur SQL ou corps brut n'est journalisé.
- La réponse de collecte ne promet pas la livraison d'une notification.
- Pas de rétention automatique ; aucun historique existant modifié.

Le contrat historique reste compatible ; les entrées sont bornées et les erreurs
techniques nettoyées. `Idempotency-Key` ajoute un rejeu HTTP explicite : sans clé,
deux appels sont deux événements. L'instant de réception généré ne participe pas
à l'empreinte de rejeu HTTP ; l'instant de la première réception reste conservé.

Les trois lectures publiques restent sans jeton client, comme dans le code
historique ; leur appel interne utilise toujours le secret du microservice.
Elles lisent les révisions réelles, pas les événements opérationnels sans révision.
Les limites maximales restent 100 par commune, 500 erreurs et 1000 avertissements.
Défauts : 10 par commune, 50 pour les synthèses ; zéro garde le défaut historique.
Les limites négatives, fractionnaires ou non finies sont maintenant refusées par
`400` avant SQL. Le filtre communal historique est conservé : les codes fictifs
`2A999`/`2B999` conviennent aux recettes, contrairement à `96001` pour ces lectures.

## Vérifier

Depuis un terminal à la racine, dépendances construites :

```sh
# Unités sans service ni écoute réseau
pnpm --filter @ban/ban-report test
# Contrat de la façade HTTP sans serveur distant
pnpm exec vitest run apps/ban-core-api/src/routes/alerts/index.test.ts
```

Les intégrations réelles et la recette guidée utilisent exclusivement des données
fictives et des ressources dédiées. Aucun endpoint utilisateur n'est accepté.
Dans ce même terminal, avec Docker local et les images `postgres:17-alpine` et
`rabbitmq:3.13-management` déjà présentes :

```sh
# Qualification sur PostgreSQL/RabbitMQ et HTTP réels, puis nettoyage ciblé
RUN_BAN_REPORT_INTEGRATION_TESTS=1 pnpm exec tsx apps/ban-report/test/collection.integration.mts
```

Le harnais vérifie le daemon local, crée des conteneurs nommés/labellisés, des
stockages tmpfs et des ports loopback libres. Aucun téléchargement, volume
persistant, fichier `.env` ou endpoint existant n'est utilisé. La suppression
vérifie chaque identité avant retrait. Une interruption brutale peut demander
un retrait manuel des seuls conteneurs portant le nom/label de l'essai.

## Recette manuelle HTTP

Dans un terminal A à la racine, mêmes prérequis, lancer le mode de recette :

```sh
# Création automatique du PostgreSQL fictif et des deux serveurs HTTP de recette
RUN_BAN_REPORT_INTEGRATION_TESTS=1 pnpm exec tsx apps/ban-report/test/collection.integration.mts --review
```

Le harnais utilise les vrais modules de collecte et de proxy HTTP, avec un montage
réduit aux alertes ; il ne démarre pas le runtime historique BAL/exports ni le worker.
Il affiche l'URL publique et un jeton fictif, puis attend. Aucun fichier n'est créé.

Dans un terminal B à la racine, remplacer les deux valeurs ci-dessous par celles
affichées dans A et les conserver pendant cette séquence :

```sh
# Configuration de la recette locale
export BAN_REPORT_REVIEW_URL='<URL affichée>'
export BAN_REPORT_REVIEW_TOKEN='<jeton fictif affiché>'
# Enregistrement de la révision fictive
curl --include "$BAN_REPORT_REVIEW_URL/api/alerts/revisions" \
  --header "Authorization: Token $BAN_REPORT_REVIEW_TOKEN" \
  --header 'Content-Type: application/json' --header 'Idempotency-Key: manual-fictional' \
  --data '{"revisionId":"manual-fictional","cog":"2A999","status":"warning","message":"Avertissement fictif"}'
```

Attendre `201`, l'enveloppe `date/status/message/response` et un identifiant dans
`response.id`. Renvoyer le même appel : même identifiant, sans nouvelle révision.
Avec la même clé et un autre `status`, attendre `409`.

```sh
# Lecture des événements de la commune fictive
curl --include "$BAN_REPORT_REVIEW_URL/api/alerts/communes/2A999/status?limit=10"
# Lecture de la synthèse des avertissements
curl --include "$BAN_REPORT_REVIEW_URL/api/alerts/warnings-summary"
# Vérification du refus d'une limite négative
curl --include "$BAN_REPORT_REVIEW_URL/api/alerts/errors-summary?limit=-1"
```

Attendre `200` avec `commune` et `revisions_recentes`, puis `200` avec `communes`
et `total`. La limite négative doit répondre `400` sans détail SQL.

```sh
# Vérification du refus sans authentification
curl --include "$BAN_REPORT_REVIEW_URL/api/alerts/revisions" \
  --header 'Content-Type: application/json' \
  --data '{"revisionId":"manual-fictional","cog":"2A999","status":"warning"}'
```

Attendre `401`. Revenir au terminal A et appuyer sur Entrée : les serveurs s'arrêtent
et le conteneur identifié est retiré. Cette recette ne démontre pas une notification
webhook ; la réponse confirme seulement la collecte.

Les abonnements, livraisons webhook, statuts croisés et push ne sont pas livrés
par cette première version de collecte.

Qualification du 11 décembre 2026 : Node.js 24.11.1, pnpm 10.12.4. Unités sans
services et compilation réussies ; parcours réel PostgreSQL/HTTP/RabbitMQ réussi.
Recette HTTP exécutée séparément : création `201`, rejeu `201` avec le même ID,
conflit `409`, refus sans jeton `401`, puis retrait des ressources dédiées.
La recette utilise le montage réduit documenté, pas l'intégralité BAL/exports.
Lectures également exécutées séparément : commune et avertissements `200`, commune
absente `404`, limite négative `400`. Les suites ciblées comptent 39 unités du
microservice, 28 de l'API et un contrat de topologie partagée réussis.

La suite `pnpm --filter @ban/prisma-client test` vérifie également l'ordre
additif du journal et les empreintes des migrations historiques. Elle ne se
connecte à aucune base ; le parcours d'intégration reste explicitement activable.
## Abonnements

Les cinq routes `/api/alerts/subscribers` et `/api/alerts/subscription/:id` sont
exposées par la façade. Celle-ci charge `BAN_REPORT_ACCOUNTS_FILE` (tableau JSON,
1 000 comptes maximum) : `id` opaque stable, `role` (`user` ou `admin`),
`tokenSha256` (empreinte SHA-256 hexadécimale du jeton public de 36 caractères).
Le fichier reste hors Git, avec des droits de lecture limités au processus.
Aucun fichier `.env` n'est chargé automatiquement par ces modules.

La façade vérifie le jeton, reconstruit `x-ban-account-id` et
`x-ban-account-role`, puis appelle le service avec son jeton interne distinct.
Les en-têtes fournis par le client ne font pas autorité. Les comptes ne donnent
aucun droit implicite de publier une révision ; cette écriture conserve son
allowlist de producteurs. `admin` concerne uniquement les abonnements.

Un utilisateur gère ses abonnements ; un administrateur peut gérer tous les
abonnements sans modifier leur propriétaire ni leur URL. Les anciens abonnements
sans propriétaire restent accessibles uniquement aux administrateurs.
Le propriétaire provient exclusivement du compte vérifié ; `createdByEmail`
est `null`, les comptes techniques n'ayant pas d'identité humaine certifiée.
Cette protection remplace le comportement historique permissif sur `createdBy`.
La consultation individuelle est désormais authentifiée, avec `404` pour un
abonnement appartenant à un autre compte. Aucune donnée existante n'est réparée.

Les destinations sont HTTPS avec toutes les adresses DNS publiques. L'admission
refuse les adresses privées, locales, réservées, encapsulées et les URL avec
identifiants. Contrairement au legacy, HTTP nécessite une exception serveur.
`BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE`, facultatif, est un tableau JSON borné :
`[{"origin":"http://127.0.0.1:12345","addresses":["127.0.0.1"]}]`.
Chaque origine doit être exacte et normalisée ; aucune wildcard ni dérogation
fournie par le client. L'ensemble des IP résolues doit appartenir à l'exception.
Ce mécanisme sert notamment aux recettes locales sur un port jetable.
Les contrats complets restent dans les fichiers OpenAPI.

Vérifications sans service, dans un terminal à la racine du dépôt, après
installation selon les versions des manifestes :

```bash
# Construction des interfaces TypeScript
pnpm --filter @ban/ban-report build
pnpm --filter @ban/ban-core-api build
# Vérification des contrats et autorisations sans réseau
pnpm --filter @ban/ban-report test
pnpm --filter @ban/ban-core-api exec vitest run src/routes/alerts
```

La création d'un abonnement ne prouve pas qu'un webhook a été livré. Les modules
HTTP et de validation n'ouvrent aucune connexion lors de leur import.

Le contrat HTTP façade/service se vérifie explicitement avec
`RUN_BAN_REPORT_HTTP_TESTS=1 pnpm exec tsx apps/ban-report/test/subscriptions-http.integration.mts`.
Ce parcours automatisé ouvre deux ports loopback aléatoires, utilise un stockage
simulé, vérifie les cinq routes, l'isolation des propriétaires et les permissions,
puis ferme ses serveurs. Il ne valide pas PostgreSQL ni la livraison des webhooks.
