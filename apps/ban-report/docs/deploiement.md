# Démarrer les alertes avec Docker

Les alertes sont désactivées par défaut. Sans `BAN_REPORT_ENABLED` ou avec `0`,
les lanceurs ignorent l’image de `ban-report`, les routes sont absentes (404)
et aucun secret d’alerte n’est requis. Garder `scripts/report-compose.sh` à côté
des deux lanceurs.

Pour activer les alertes, définir `BAN_REPORT_ENABLED=1` dans `.env.docker`
(ou `.env` si le premier est absent). Une valeur exportée dans le terminal
prime sur le fichier. Seuls `0` et `1` sont valides. Une valeur vide est refusée.
L’option explicite `--with-report` force l’activation même avec `0`.
Le changement prend effet au prochain lancement, sans interrompre un envoi en cours
par la seule modification du fichier.

| Processus | Rôle | Connexions |
| --- | --- | --- |
| `ban-core-api` | Présente les routes publiques et vérifie la session BAN. | PostgreSQL et serveur interne |
| `ban-report` | Enregistre les événements et les livraisons à effectuer. | PostgreSQL, et pour les statuts, Lookup et Dépôt |
| `ban-report-worker` | Consomme les événements RabbitMQ et livre les webhooks en attente. | PostgreSQL, RabbitMQ et destinataires autorisés |

Les deux derniers processus utilisent la même image, avec respectivement
`node dist/index.js` et `node dist/worker.js`. Seule la façade publie un port
applicatif sur l’hôte. L’adresse `http://ban-report:3000` est interne au réseau
Docker. Réserver ce réseau à des services de confiance. Le jeton de service
authentifie les échanges HTTP sans les chiffrer.

Le lanceur transmet aussi le choix effectif à `merger`, y compris si
`--with-report` ou l’environnement du terminal remplace la valeur du fichier
commun. Avec une version de `merger` qui publie des alertes, vérifier que le
producteur et le consommateur utilisent le même vhost, le même préfixe
(`BAN_REPORT_NAMESPACE`) et le même échange (`BAN_REPORT_EXCHANGE`).
Activer cette option seule ne fournit pas la fonctionnalité de détection.

## Préparer l’environnement

1. Vérifier la destination PostgreSQL et préparer le schéma avec les migrations
   du dépôt, dont celles du journal, des livraisons et des sessions vérifiées.
   Avant d’appliquer `0024_report_collector_version`, suivre la [procédure de
   bascule du collecteur](../README.md#bascule-et-retour-arrière).
   Les lanceurs ne migrent aucune base. Sur une installation existante, tester
   la restauration et les migrations en recette avant la bascule.
2. Conserver le routage de `/api/session` vers le service d’identité. Vérifier
   la présence des sessions vérifiées et les [droits PostgreSQL](../README.md#reprendre-les-abonnements-des-agents).
   Un agent doit pouvoir créer et révoquer une session pendant la transition.
3. Dans le fichier d’infrastructure de confiance (`.env.docker` prioritaire,
   sinon `.env`), utiliser les noms et ports **internes** des conteneurs dans
   les URI. Par exemple, PostgreSQL est joignable sur `postgres:5432`.
   La façade utilise `PG_URL`. Le serveur et le consommateur ont chacun
   leur propre rôle sur la même base. Le consommateur se connecte à
   `rabbitmq:5672` avec un compte réservé à la collecte.
4. Injecter les variables privées dans l’environnement du lanceur depuis le
   gestionnaire de secrets. Laisser leurs lignes commentées dans le fichier
   partagé. Ne pas y définir `BAN_REPORT_URL`, fourni par le lanceur.
   Ne pas publier les fichiers Compose générés ni la sortie complète de
   `docker compose config`, qui peuvent contenir les secrets de l’infrastructure.

| Variable du lanceur | Destination et règle |
| --- | --- |
| `BAN_REPORT_PG_URL` | URI PostgreSQL du serveur interne. |
| `BAN_REPORT_WORKER_PG_URL` | URI PostgreSQL du consommateur de webhooks. |
| `BAN_REPORT_RABBITMQ_USER`, `BAN_REPORT_RABBITMQ_PASSWORD` | Compte et mot de passe du consommateur, distincts de ceux qui initialisent le courtier. |
| `BAN_REPORT_INTERNAL_TOKEN` | Façade et serveur uniquement. 32 à 128 caractères alphanumériques, tiret ou soulignement. Utiliser un secret distinct des autres jetons. |
| `BAN_API_AUTHORIZED_TOKENS` | Façade uniquement. Au moins un jeton client de 36 caractères. Séparer les valeurs par des virgules sans espaces. |
| `BAN_REPORT_ACCOUNTS_FILE` | Facultatif. Fichier JSON des comptes techniques, monté en lecture seule dans la façade. Inutile pour les sessions ProConnect. |
| `BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE` | Facultatif. Même politique de destinations, montée en lecture seule dans le serveur et le consommateur. |
| `BAN_REPORT_LOOKUP_MONGO_URI`, `BAN_REPORT_LOOKUP_MONGO_DB`, `API_DEPOT_URL` | Ensemble ou toutes absentes. Sans ces trois valeurs, les statuts croisés sont indisponibles. La collecte reste utilisable. |

Les fichiers optionnels doivent exister à des chemins absolus sur l’hôte Docker
et être lisibles par l’utilisateur du conteneur. Conserver les chemins à
disposition pour l’arrêt de la configuration précédente.
Vérifier le [format des fichiers et les destinations](../README.md#comptes-techniques-et-destinations)
en recette. Recenser les URL privées, HTTP, les redirections et les éventuels
proxys sortants. Le consommateur ne reprend pas automatiquement les paramètres
de proxy historiques. Si une sortie par proxy est obligatoire, suspendre la bascule
tant que ce trajet n’a pas été qualifié.

## Isoler les droits avant activation

Le lanceur transmet à chaque processus ses propres identifiants sous les noms
attendus par le service (`PG_URL`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`).
Utiliser trois URI `postgresql://ROLE:MOT_DE_PASSE@postgres:5432/BASE` avec
des rôles distincts et le même hôte, port et nom de base. Encoder les caractères
réservés des mots de passe. Les seuls paramètres admis par le lanceur sont
`schema`, `sslmode`, `connect_timeout` et `application_name`.
Le serveur et le consommateur doivent avoir des rôles distincts de `PG_USER`.

Les lanceurs vérifient les valeurs lors de `apply`. Ils ne créent aucun rôle
applicatif et ne vérifient pas les privilèges effectifs. Sur une installation
neuve, démarrer sans alertes, puis faire préparer les rôles par l’exploitation.
Ne donner à ces comptes ni privilège administrateur ni héritage étendu.

- **Façade** — Pour les alertes, limiter les [droits sur les sessions](../README.md#reprendre-les-abonnements-des-agents)
  aux colonnes nécessaires à l’authentification.
- **Serveur et consommateur** — Aucun droit sur `ban.session`. Accorder `USAGE`
  sur les schémas `ban` et `ban_report`, `SELECT, INSERT` sur `ban_report.event`,
  `INSERT` sur `ban.revisions` et `SELECT, INSERT, UPDATE` sur `ban_report.delivery`.
- **Serveur seul** — Ajouter `SELECT` sur `ban.revisions` et
  `SELECT, INSERT, UPDATE, DELETE` sur `ban.subscribers`.
- **Consommateur seul** — Sur `ban.subscribers`, ajouter `SELECT` sur
  `id`, `isActive`, `statusesToFollow`, `districtsToFollow` et `webhookUrl`.
  La lecture avec verrou `FOR SHARE` exige aussi un droit `UPDATE` sur
  au moins une colonne. Le limiter à `subscriptionName`.

Créer le compte RabbitMQ sans tag administrateur, de préférence dans un vhost
réservé aux alertes si le producteur peut y publier. Avec les noms par défaut,
appliquer les permissions suivantes dans ce vhost. Adapter les expressions
si l’échange ou le préfixe change.

- Configuration — `^ban\.report\.(events|collect(\.retry|\.failed)?)$`
- Écriture — `^(ban\.report\.(events|collect)|amq\.default)$`
- Lecture — `^ban\.report\.(events|collect(\.retry)?)$`

La publication directe des reprises et quarantaines utilise `amq.default`.
En vhost partagé, cette autorisation permet aussi de publier vers les autres
files connues du vhost. Le préfixe seul n’isole donc pas les messages.
Modifier les variables d’initialisation ne met pas à jour les comptes d’un
courtier existant.

## Contrôler le plan

Dans un terminal à la racine d’une copie dédiée, avec Docker local et une
configuration fictive, remplacer `TAG_FIXE` par le tag à qualifier.

```bash
# Plan sans alertes, puis avec les deux processus
BAN_REPORT_ENABLED=0 bash scripts/deploy-prod.sh TAG_FIXE plan
BAN_REPORT_ENABLED=1 bash scripts/deploy-prod.sh TAG_FIXE plan

# Activation explicite pour les images construites localement
bash scripts/deploy-dev.sh plan --with-report
```

Seuls les deux derniers plans doivent inclure le serveur interne et le consommateur,
sans port publié. Vérifier que `BAN_REPORT_ENABLED=2` provoque un refus.
Avec les alertes activées et la seule variable `BAN_REPORT_LOOKUP_MONGO_DB` du groupe de statuts,
le plan doit échouer sans arrêter de service. Retirer cette valeur d’essai.
Les commandes génériques de développement et de démarrage depuis des artefacts
ne configurent pas ces deux processus. Pour les exécuter hors Docker, suivre le
[guide de démarrage manuel](../README.md#démarrer).
Le plan ne démarre rien et ne vérifie ni les accès réseau ni la validité
des secrets. Les [essais isolés du service](../README.md#vérifier) permettent
de contrôler la collecte et les livraisons avant la mise en service.

## Basculer et revenir en arrière

- **Avant toute bascule**, vérifier la [conservation des messages RabbitMQ](../../../RABBITMQ.md#conservation-des-messages-avec-docker),
  même lorsque les alertes restent désactivées. Un ancien volume anonyme bloque
  le remplacement. Prévoir une reprise supervisée.
- Si le collecteur existe déjà, [vérifier le type de la file de reprise](../README.md#reprises-et-changement-de-type-de-file)
  avant de démarrer la nouvelle version. Une file classique doit être vidée
  avant son remplacement par une file quorum.
- **Avant l’activation**, compter les abonnements actifs et inactifs, vérifier les
  filtres et les droits de deux propriétaires distincts. Aucune réattribution
  automatique. Identifier les messages en attente et les envois déjà effectués.
- **Lors d’une opération autorisée**, suspendre les producteurs, laisser terminer
  les envois historiques et remplacer `plan` par `apply` sur la commande choisie.
  Conserver les options des autres services nécessaires. Cette action remplace
  la pile Docker. Elle peut interrompre les autres applications.
- **En recette**, contrôler que les deux rôles de `ban-report` ne peuvent
  pas lire `ban.session`. Vérifier une collecte HTTP, une collecte RabbitMQ,
  une reprise et la quarantaine avec les identités dédiées.
- **Avant réouverture**, vérifier les deux processus, la session et les
  abonnements. En recette, faire publier une révision fictive vers une destination
  dédiée. Attendre la réception et l’état `delivered`. Le code HTTP 201 prouve
  seulement l’enregistrement. Raccorder chaque producteur à une seule entrée
  puis reprendre le trafic.
- **En cas de retour arrière**, suspendre de nouveau les producteurs, contrôler
  les files RabbitMQ et les envois en cours, puis vérifier le plan du tag précédent
  avec `BAN_REPORT_ENABLED=0` et sans `--with-report`. Conserver les volumes
  et l’historique. Après la migration du journal, maintenir la collecte suspendue
  tant que le serveur et le consommateur ne savent pas écrire la version 2.
  Une livraison encore en attente pourra repartir au redémarrage
  du consommateur. Ne pas la réémettre sans vérifier la réception chez le destinataire.

À l’arrêt, le consommateur ne demande plus de nouveau webhook. Il termine la
réservation ou l’envoi en cours et enregistre le résultat avant de fermer ses
connexions. Docker lui laisse 60 secondes. Après une interruption forcée,
une livraison dont le bail expire peut être tentée de nouveau.

Dans un client SQL relié à la base préalablement identifiée, cette lecture permet
de suivre les livraisons sans afficher d’URL ni de message.

```sql
SELECT state, count(*) FROM ban_report.delivery GROUP BY state ORDER BY state;
```

Examiner les lignes `pending`, `inflight` et `failed` avant tout changement
de circuit. Pour une requête dont la réponse a été perdue, utiliser la clé
d’idempotence côté destinataire afin d’éviter un double envoi.
