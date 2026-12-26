# BAN Report

Microservice de collecte des événements BAL/opérationnels, consultation des alertes
et livraison de notifications webhook. `ban-core-api` expose la façade publique ;
les interfaces internes exigent un jeton de service distinct.

[Contrats HTTP publics](../ban-core-api/src/routes/alerts/openapi.yaml) ·
[Contrats internes](openapi.yaml) · [Contrat RabbitMQ](../../RABBITMQ.md)

[Démarrage Docker et procédure de bascule](docs/deploiement.md)

## Démarrer

Par défaut, le serveur et le consommateur quittent sans ouvrir de connexion.
La façade ne publie aucune route d’alerte. Définir `BAN_REPORT_ENABLED=1` dans
les trois processus pour les activer. Seuls `0` et `1` sont acceptés, une valeur
vide est invalide. L’absence de variable équivaut à `0`.

Dans un terminal à la racine, utiliser les versions des manifestes et renseigner
les variables du [modèle](.env.example). Aucun exécutable ne charge `.env` ni ne
lance de migration. Préparer exclusivement une base **jetable dédiée**, avec le
schéma BAN et les migrations du dépôt, incluant `0017_ban_report_events`,
`0019_ban_report_delivery`, `0023_verified_session_lookup` et
`0024_report_collector_version`.
La génération Prisma ne se connecte pas à la base.

```bash
# Installation figée et construction des dépendances
pnpm install --frozen-lockfile
pnpm --filter @ban/prisma-client exec prisma generate --config tests/prisma.config.ts
pnpm build:packages
pnpm --filter @ban/ban-report build
# Démarrage HTTP interne sur loopback et port libre, URL affichée
BAN_REPORT_ENABLED=1 pnpm --filter @ban/ban-report dev
```

Utiliser les [droits propres à chaque processus](docs/deploiement.md#isoler-les-droits-avant-activation).
Aucun octroi sur une base existante n’est nécessaire pour une recette.

Dans un second terminal à la racine, définir `PG_URL` avec le rôle du consommateur
sur la même base et conserver la politique des destinations. Le consommateur
ne requiert aucun jeton HTTP. Définir les paramètres du RabbitMQ dédié avec
`RABBITMQ_HOST`,
`RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `RABBITMQ_VHOST`.

```bash
# Consommation des événements et traitement des livraisons, sans serveur HTTP
BAN_REPORT_ENABLED=1 pnpm --filter @ban/ban-report worker
```

Côté façade, définir `BAN_REPORT_ENABLED=1`, `BAN_REPORT_URL`, le même `BAN_REPORT_INTERNAL_TOKEN`, et
`BAN_API_AUTHORIZED_TOKENS` (producteurs historiques, jetons de 36 caractères
séparés par des virgules). Une fois activée, la façade exige cette URL. Le runtime
historique de la façade exige ses propres destinations PostgreSQL/RabbitMQ :
ne pas démarrer ses services partagés pour une recette.

### Transport des identifiants

Réserver les noms `ban-report` et `rabbitmq` au réseau Docker de confiance.
Comme sur la boucle locale, la façade peut alors joindre le serveur en HTTP
et le consommateur utilise AMQP. Pour tout autre hôte, la façade exige HTTPS
et le consommateur utilise AMQPS. Indiquer le port TLS du courtier dans
`RABBITMQ_PORT` (généralement `5671`) et utiliser un certificat reconnu par Node.
Placer un relais HTTPS devant le serveur HTTP si la façade est distante.

## Reprendre les abonnements des agents

Pour les cinq routes d’abonnement, le client historique présente son jeton
`Authorization: Token …` et la session BAN dans `X-Ban-Session`. L’ouverture,
la vérification ProConnect (y compris le niveau de double authentification),
la révocation et la purge restent assurées par le service de sessions existant.
Conserver ce service et sa route `/api/session` pendant la transition.

La façade et le service d’identité doivent utiliser le même registre `ban.session`.
La migration additive `0023_verified_session_lookup` prépare les colonnes de lecture
sur une base neuve. Elle ne délivre aucune session et ne réactive aucune ligne.
Une base historique doit déjà posséder les migrations de sessions vérifiées.
Le rôle de la façade doit pouvoir lire `sub`, `email`, `tokenHash`, `expiresAt`,
`lastSeenAt` et mettre à jour uniquement `lastSeenAt` pour ce contrôle.

La façade vérifie l’empreinte du jeton de session, l’expiration et les deux heures
d’inactivité en une écriture conditionnelle. Seuls le sujet vérifié et, à la
création, son courriel sont transmis au service interne. Protéger ce lien et ne
pas journaliser ses en-têtes. Le corps et la requête ne choisissent jamais
l’identité de l’agent. Les abonnements existants restent dans `ban.subscribers`,
associés au même sujet, sans réattribution, activation ni envoi rétroactif.

Le filtre administrateur `createdBy` compare le sujet exact, jusqu’à 255 caractères
sans caractère de contrôle. Les espaces, les accents et la casse sont conservés.
Les règles d’identification des comptes techniques restent inchangées.
La liste n’est pas paginée. La façade conserve sa limite de 32 Mio par réponse
interne et vérifie chaque abonnement avant de le retourner.

### Bascule et retour arrière

1. Vérifier les destinations avec des récepteurs de test. Suspendre les entrées
   HTTP et les producteurs RabbitMQ. Vider la collecte et les reprises, contrôler
   les messages non acquittés, puis arrêter tous les anciens collecteurs.
2. Sur la base identifiée, appliquer les migrations avant de redémarrer.
   `0024_report_collector_version` prend un verrou sur le journal. Les lignes
   existantes sont repérées par la valeur 1, sans recalcul des destinataires.
   Toute nouvelle écriture doit fournir explicitement la version de collecte.
   Les anciens exécutables qui omettent cette colonne ne peuvent plus valider
   de dépôt, même si les deux versions coexistent par erreur.
3. Démarrer le serveur et le consommateur compatibles avec la version 2.
   Envoyer un événement fictif à un abonnement de test, vérifier une seule
   livraison, puis rejouer à identité identique. Vérifier que les abonnements
   inactifs le restent. Rouvrir les entrées après ces contrôles.
4. Si un retour arrière s’impose, suspendre de nouveau toutes les entrées avant
   de changer d’image. Conserver la migration et les files. Garder un collecteur
   compatible ou maintenir la collecte suspendue jusqu’à son rétablissement.
   Ne pas restaurer une valeur par défaut pour contourner le refus. Toute écriture
   directe dans le journal doit passer par le collecteur compatible.

### Si la préparation des livraisons échoue

Traiter une panne de `ban_report.delivery` comme une **panne de collecte**.
La transaction annule le journal et la projection de révision avec les livraisons.
Surveiller les erreurs HTTP, les reprises et la profondeur de
`ban.report.collect.failed`. Après rétablissement, vérifier les droits et
l’enregistrement d’un événement de test avant le rejeu.

- Pour HTTP, le producteur renvoie la même requête avec la même
  `Idempotency-Key`. Prévoir cette clé dès le premier appel.
- Pour RabbitMQ, après trois reprises, les événements valides en quarantaine
  restent à traiter. Le redémarrage ne les rejoue pas. Pour chaque message
  `storage-retry-exhausted`, vérifier la cause et les destinataires actuels
  avant de republier uniquement son champ `event` à identité inchangée sur
  l’échange de collecte, avec la clé `report.event.v1` et sans compteur de
  reprise. Attendre la confirmation et le routage avant d’acquitter le message
  de quarantaine. Contrôler ensuite le journal et les livraisons. Ne pas
  appliquer cette procédure aux conflits d’identité ou aux entrées invalides.

Une nouvelle collecte évalue les abonnements actifs à cet instant. Un événement
déjà enregistré reste un doublon et ne recrée aucune livraison.

### Vérification manuelle avec deux agents fictifs

Sur une pile jetable avec le service de sessions et un fournisseur ProConnect
de test, ouvrir deux sessions de sujets différents. Dans un client HTTP, préparer
les en-têtes `Authorization` et `X-Ban-Session` du premier agent. Utiliser une URL
de réception de test autorisée, distincte pour chaque essai.

1. Envoyer `POST /api/alerts/subscribers` avec `webhookUrl` et un `createdBy`
   fictif différent. Conserver l’identifiant retourné par le HTTP 201.
2. Lire `GET /api/alerts/subscribers`. Seuls les abonnements du premier agent
   doivent apparaître avec son identité et le courriel vérifié à la création.
3. Avec la seconde session, lire puis modifier `/api/alerts/subscription/{id}`.
   Les deux réponses doivent valoir 404. Sans session, attendre 401.
4. Supprimer l’abonnement avec la première session, révoquer les sessions de test
   et vérifier le refus de lecture avec une session révoquée. Retirer les seuls
   services de cet essai. Ne jamais journaliser les jetons ou URL de réception.

## Comptes techniques et destinations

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
aucun droit implicite de publier une révision. Les jetons des clients historiques
et des comptes techniques doivent être distincts. Réserver aux comptes techniques
des identifiants sans correspondance avec les sujets ProConnect.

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
  `ban.report.collect`. Acquittement après persistance ou transfert confirmé.
  En cas de panne, trois reprises TTL de 30 s puis
  quarantaine `ban.report.collect.failed`. Une publication de reprise échouée
  reste non acquittée. Aucun corps invalide brut ni erreur SQL n'est journalisé.
- Si Rascal ne peut pas décoder le JSON, seule la raison `invalid-event` est
  transmise à la file d’échec. Le consommateur attend la confirmation du transfert.
  En cas d’échec, il remet l’original en file après cinq secondes.
- Chaque événement nouveau crée, dans sa transaction, un job par abonnement actif
  correspondant au statut et à la commune. Liste de communes vide : toutes ;
  événement sans commune : seuls ces abonnements globaux. Un rejeu ne recalcule
  pas les destinataires. La collecte ne prouve pas une livraison.
- Livraisons : `SKIP LOCKED`, bail de 60 s, cinq tentatives maximum, reprises après
  30/60/120/240 s. Un bail interrompu expire ; le dernier bail expiré devient un
  échec terminal observable. La désactivation annule les livraisons en attente et
  leurs reprises dans la même transaction, y compris si l’abonnement est réactivé
  immédiatement. Une requête déjà réservée peut encore aboutir. Son succès est
  enregistré, son échec ne provoque aucun nouvel essai. Supprimer l’abonnement
  supprime aussi les livraisons associées. Pour la désactivation, le serveur HTTP
  doit pouvoir lire et mettre à jour les livraisons dans `ban_report.delivery`.
- Chaque tentative revalide le DNS et épingle l'IP, en conservant Host/SNI et TLS.
  Aucune redirection ni authentification interne transmise. DNS 3 s, requête 10 s,
  corps sortant 128 Kio, en-têtes entrants 16 Kio et réponse 64 Kio.
- Format webhook `{text}`, sans faux identifiant BAL ; replis historiques conservés
  pour les révisions sans message ou nom de commune. `Idempotency-Key` du webhook
  contient l'UUID du job. La date du texte est celle de l'événement et reste stable aux reprises. Une réponse perdue peut entraîner un second appel :
  aucune garantie « exactement une fois ». Pas de rétention automatique.

Les autres propriétaires obtiennent `404`. L’URL et le propriétaire restent immuables.
Les comptes techniques ont un courriel nul. HTTP nécessite une exception serveur.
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

### Reprises et changement de type de file

La file `ban.report.collect.retry` utilise le type quorum avec rejet des nouvelles
publications en cas de saturation et transfert au moins une fois. Si la liaison
de retour manque à l’expiration, RabbitMQ conserve le message et réessaie.
Le délai de 30 secondes est un minimum. Une livraison en double reste possible.
Vérifier la prise en charge du transfert au moins une fois sur le courtier et
surveiller les messages bloqués dans la file de reprise.

RabbitMQ ne convertit pas une file classique en quorum. Si la file de reprise
existe déjà en type classique, suspendre les producteurs, laisser le consommateur
en place et vérifier dans RabbitMQ Management, sur le bon vhost et préfixe, que
la collecte et la reprise restent à zéro (prêts et non acquittés) pendant au
moins un cycle de reprise. Arrêter ensuite le consommateur et vérifier à nouveau
les compteurs. En cas de doute ou de message restant, interrompre la bascule.
Supprimer uniquement la file de reprise vide et inutilisée. Redémarrer le
consommateur, vérifier le type quorum, les arguments `x-dead-letter-strategy`
(`at-least-once`), `x-overflow` (`reject-publish`) et la liaison de retour avant
de relancer les producteurs. Conserver la collecte et la file d’échec.

Si le port HTTP est occupé, le démarrage échoue et libère le pool PostgreSQL.
Une déconnexion PostgreSQL inactive est signalée sans exposer la connexion.

### Lecture des révisions

Le producteur `legacy-http` est réservé à l’adaptateur historique. Les événements
structurés HTTP et RabbitMQ doivent utiliser leur propre producteur. Rejouer
chaque événement par son canal d’origine. Un texte vide reste distinct de
`null`. Les caractères Unicode incomplets sont refusés avant écriture.

La synthèse recherche les avertissements de la dernière révision de chaque commune.
Un même identifiant de révision peut concerner plusieurs communes. Un succès sur
la même révision n’efface pas ses avertissements. À horodatage égal, les
lectures retiennent l’identifiant de ligne le plus élevé pour départager les
événements de façon stable. Ce choix ne donne pas leur ordre d’arrivée.

Les limites maximales restent 100 par commune, 500 erreurs et 1000 avertissements.
La façade borne les réponses internes à 32 Mio pour une commune, 64 Mio pour
les erreurs et 128 Mio pour les avertissements. Ces plafonds couvrent les
messages de 20 000 caractères, y compris les échappements JSON.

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

Le test contrôle aussi la reprise après une liaison absente et le traitement
d’un JSON illisible. Seul le courtier jetable accélère son intervalle interne de
nouvelle tentative, à une seconde. Le test utilise un TTL de 50 ms.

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
