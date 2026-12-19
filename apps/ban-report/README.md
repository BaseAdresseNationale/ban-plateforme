# BAN Report

Microservice de collecte des événements BAL/opérationnels, consultation des alertes
et livraison de notifications webhook. `ban-core-api` expose la façade publique ;
les interfaces internes exigent un jeton de service distinct.

[Contrats HTTP publics](../ban-core-api/src/routes/alerts/openapi.yaml) ·
[Contrats internes](openapi.yaml) · [Contrat RabbitMQ](../../RABBITMQ.md)

## Démarrer

Dans un terminal à la racine, utiliser les versions des manifestes et renseigner
les variables du [modèle](.env.example). Aucun exécutable ne charge `.env` ni ne
lance de migration. Préparer exclusivement une base **jetable dédiée**, avec le
schéma BAN puis `0017_ban_report_events` et `0019_ban_report_delivery`.
La génération Prisma ne se connecte pas à la base.

```bash
# Installation figée et construction des dépendances
pnpm install --frozen-lockfile
pnpm --filter @ban/prisma-client exec prisma generate --config tests/prisma.config.ts
pnpm build:packages
pnpm --filter @ban/ban-report build
# Démarrage HTTP interne sur loopback et port libre, URL affichée
pnpm --filter @ban/ban-report dev
```

Le rôle PostgreSQL nécessite `USAGE` sur `ban`/`ban_report`, `SELECT, INSERT` sur
`ban_report.event`/`ban.revisions`, CRUD sur `ban.subscribers`/`ban_report.delivery`.
Aucun octroi sur une base existante n'est nécessaire pour une recette.

Dans un second terminal à la racine, conserver `PG_URL`/`BAN_REPORT_INTERNAL_TOKEN`
et définir les paramètres explicites du RabbitMQ dédié : `RABBITMQ_HOST`,
`RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `RABBITMQ_VHOST`.

```bash
# Consommation des événements et traitement des livraisons, sans serveur HTTP
pnpm --filter @ban/ban-report worker
```

Côté façade, définir `BAN_REPORT_URL`, le même `BAN_REPORT_INTERNAL_TOKEN`, et
`BAN_API_AUTHORIZED_TOKENS` (producteurs historiques, jetons de 36 caractères
séparés par des virgules). Sans URL, les routes ne sont pas montées. Le runtime
historique de la façade exige ses propres destinations PostgreSQL/RabbitMQ :
ne pas démarrer ses services partagés pour une recette.

## Comptes et destinations

`BAN_REPORT_ACCOUNTS_FILE`, chargé exclusivement par la façade, désigne un tableau
JSON de 1 000 comptes maximum : `{id, role, tokenSha256}`. `id` est opaque et
stable, `role` vaut `user` ou `admin`, `tokenSha256` est l'empreinte SHA-256
hexadécimale d'un jeton public de 36 caractères. Conserver ce fichier hors Git,
avec des droits de lecture limités au processus ; les jetons internes ne peuvent
y être réutilisés. Aucun compte n'est configuré dans `ban-report`.

La façade vérifie le compte puis reconstruit `x-ban-account-id` et
`x-ban-account-role` sous authentification interne. Les en-têtes externes et
`createdBy` ne prouvent jamais l'identité. `user` gère ses abonnements ; `admin`
gère tous les abonnements, sans pouvoir modifier URL ou propriétaire. Un ancien
abonnement sans propriétaire reste accessible uniquement aux administrateurs.
Le rôle admin ne donne aucun droit sur les autres familles et un compte ne donne
aucun droit implicite de publier une révision. ProConnect reste indépendant.

Les destinations sont HTTPS, sans identifiants dans l'URL, et toutes leurs IP DNS
doivent être publiques. Les adresses locales, privées, réservées et encapsulées
non publiques sont refusées. `BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE` peut contenir
un tableau serveur borné d'origines normalisées et d'IP exactes, par exemple :
`[{"origin":"http://127.0.0.1:12345","addresses":["127.0.0.1"]}]`.
Aucune wildcard ni dérogation client ; si une exception existe, toutes les IP
résolues doivent appartenir à son ensemble, à l'admission et à chaque tentative.

## Garanties et divergences

- Journal `(producer,eventId)` et projection des vraies révisions dans la même
  transaction. Rejeu identique : même UUID ; contenu différent : conflit.
  Un événement opérationnel sans `revisionId` ne crée aucune révision BAL.
- `Idempotency-Key` HTTP est facultative ; sans clé, deux appels font deux événements.
  L'instant de réception généré ne participe pas à son empreinte ; le premier
  instant reste conservé. Ne jamais dédupliquer par la seule révision BAL.
- RabbitMQ : échange durable `ban.report.events`, clé `report.event.v1`, file
  `ban.report.collect`. ACK après persistance ; trois reprises TTL de 30 s puis
  quarantaine `ban.report.collect.failed`. Une publication de reprise échouée
  reste non acquittée. Aucun corps invalide brut ni erreur SQL n'est journalisé.
- Chaque événement nouveau crée, dans sa transaction, un job par abonnement actif
  correspondant au statut et à la commune. Liste de communes vide : toutes ;
  événement sans commune : seuls ces abonnements globaux. Un rejeu ne recalcule
  pas les destinataires. La collecte ne prouve pas une livraison.
- Livraisons : `SKIP LOCKED`, bail de 60 s, cinq tentatives maximum, reprises après
  30/60/120/240 s. Un bail interrompu expire ; le dernier bail expiré devient un
  échec terminal observable. Désactivation : annulation des jobs en attente,
  sans promesse d'arrêter une requête déjà partie. Suppression : retrait des jobs associés.
- Chaque tentative revalide le DNS et épingle l'IP, en conservant Host/SNI et TLS.
  Aucune redirection ni authentification interne transmise. DNS 3 s, requête 10 s,
  corps sortant 128 Kio, en-têtes entrants 16 Kio et réponse 64 Kio.
- Format webhook `{text}`, sans faux identifiant BAL ; replis historiques conservés
  pour les révisions sans message ou nom de commune. `Idempotency-Key` du webhook
  contient l'UUID du job. La date du texte est celle de l'événement et reste stable aux reprises. Une réponse perdue peut entraîner un second appel :
  aucune garantie « exactement une fois ». Pas de rétention automatique.

Écarts de sécurité assumés avec le legacy : consultation individuelle authentifiée,
`404` pour un autre propriétaire, propriétaire dérivé du compte, email `null`
pour les comptes techniques, URL/owner immuables, HTTP soumis à exception serveur.
Aucune donnée historique n'est réparée. Les lectures de révisions restent publiques,
avec les limites historiques ; limites négatives, fractionnaires et non finies
refusées avant SQL. Le filtre communal historique accepte les exemples fictifs
`2A999`/`2B999`, contrairement à `96001` pour ces lectures.

Observation, dans le client SQL connecté à la **base dédiée** :

```sql
-- État des livraisons sans URL ni contenu du message
SELECT d.id, e.producer, e.event_id, d.state, d.attempts,
       d.last_reason, d.http_status, d.finished_at
FROM ban_report.delivery d JOIN ban_report.event e ON e.id=d.event_id
ORDER BY d.created_at DESC LIMIT 100;
```

## Vérifier

Dans un terminal à la racine, dépendances construites :

```bash
# Unités sans services et contrôles du registre de migrations immuables
pnpm --filter @ban/ban-report test
pnpm --filter @ban/ban-core-api exec vitest run src/routes/alerts
pnpm --filter @ban/prisma-client test
# Contrat HTTP réel avec stockage simulé, ports loopback jetables
RUN_BAN_REPORT_HTTP_TESTS=1 pnpm exec tsx apps/ban-report/test/subscriptions-http.integration.mts
# PostgreSQL/RabbitMQ/HTTP/webhook réels sur ressources dédiées
RUN_BAN_REPORT_INTEGRATION_TESTS=1 pnpm exec tsx apps/ban-report/test/collection.integration.mts
```

L'intégration exige Docker local et les images `postgres:17-alpine` et
`rabbitmq:3.13-management` déjà présentes. Le harnais vérifie les identités,
crée conteneurs nommés/labellisés, tmpfs et ports loopback libres, puis les retire
par ID vérifié. Aucun téléchargement, `.env`, volume persistant ou endpoint
existant. Une interruption brutale peut demander le retrait manuel des seuls
conteneurs identifiés par le nom/label de l'essai.

## Recette humaine

Dans un terminal A à la racine, mêmes prérequis (PostgreSQL seul en mode interactif) :

```bash
# Création automatique d'une base tmpfs, des API et d'un webhook loopback
RUN_BAN_REPORT_INTEGRATION_TESTS=1 pnpm exec tsx apps/ban-report/test/collection.integration.mts --review
```

Après ses contrôles automatisés, le harnais affiche les URL et jetons **fictifs**.
Il configure les comptes et l'exception exacte du webhook. Les factories HTTP/SQL
sont réelles ; le runtime complet de la façade et RabbitMQ ne sont pas démarrés.
Dans un terminal B à la racine, renseigner `API`, `HOOK`, `USER_TOKEN` et
`PRODUCER_TOKEN` avec les valeurs affichées ; conserver ces variables :

```bash
# Abonnement global aux avertissements : 201 attendu
curl -i "$API/api/alerts/subscribers" -H "Authorization: Token $USER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"webhookUrl\":\"$HOOK\",\"statusesToFollow\":[\"warning\"]}"
# Liste du propriétaire : 200 attendu
curl -i "$API/api/alerts/subscribers" -H "Authorization: Token $USER_TOKEN"
# Révision fictive : 201 puis compteur webhook augmenté dans A
curl -i "$API/api/alerts/revisions" -H "Authorization: Token $PRODUCER_TOKEN" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: human-fixture' \
  -d '{"revisionId":"human-fictional","cog":"2A999","status":"warning"}'
# Refus sans identité : 401 attendu
curl -i "$API/api/alerts/subscribers"
```

Rejouer la publication avec la même clé conserve l'UUID sans nouveau webhook.
Renseigner `ID` avec l'UUID d'abonnement retourné :

```bash
# Désactivation puis suppression de l'abonnement fictif : deux réponses 200
curl -i -X PATCH "$API/api/alerts/subscription/$ID" \
  -H "Authorization: Token $USER_TOKEN" -H 'Content-Type: application/json' -d '{"isActive":false}'
curl -i -X DELETE "$API/api/alerts/subscription/$ID" -H "Authorization: Token $USER_TOKEN"
```

Entrée dans A arrête les serveurs et retire les seuls conteneurs créés après
vérification d'identité. L'état réellement vérifié de la recette est indiqué dans
la description de livraison ; une suite verte ne remplace pas la manipulation humaine.


## Statuts croisés des communes

Les deux [lectures HTTP](../ban-core-api/src/routes/alerts/openapi.yaml) de
`statuts-communes` comparent l'historique PostgreSQL, la révision courante du Dépôt
et la **version réellement publiée** de la commune dans MongoDB. Aucun calcul
n'est déduit d'un événement `success` ou de la seule écriture PostgreSQL.
Leur contrat et leur recette sont détaillés [ici](docs/commune-status.md).
