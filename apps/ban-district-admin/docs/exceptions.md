# Exceptions de transfert d’identifiants

Le registre `district_admin.authorized_cog` est une liste d’exceptions à certaines restrictions
de transfert d’identifiants BAN entre communes. Ce n’est ni le référentiel officiel du COG, ni
une autorisation utilisateur. Son ajout ne crée aucune commune BAN et n’en corrige aucune.
Le stockage PostgreSQL remplace le registre Mongo historique ; aucun import n’est automatique.

## Consulter

Le serveur administratif expose une interface interne, protégée par un jeton de service.
`ban-core-api` expose les anciennes URL et transmet uniquement les opérations prévues.
Les lectures publiques restent anonymes ; le jeton interne ne doit pas parvenir aux clients.

| Interface publique | Interface interne | Résultat |
|---|---|---|
| `GET /api/district/authorized/cogs` | `GET /internal/district/authorized/cogs` | Liste triée des codes |
| `GET /api/district/authorized/cogs/:cog` | `GET /internal/district/authorized/cogs/:cog` | `{cog,isAuthorized}` |
| `POST /api/district/authorized/cogs` | `POST /internal/district/authorized/cogs` | Ajout des codes et compteurs |
| `DELETE /api/district/authorized/cogs` | `DELETE /internal/district/authorized/cogs` | Retrait des codes et compteurs |

La réponse conserve l’enveloppe `{date,status,message,response}`. Un code absent ou non officiel
renvoie `isAuthorized:false`, sans création ni rapprochement de commune. Une erreur interne
est une réponse générique `500`, sans SQL ou configuration. Le contrat [OpenAPI](../openapi.yaml)
décrit le serveur interne ; celui de l’API publique est conservé auprès de sa façade.

## Configuration et lancement

Dans un terminal à la racine du worktree, utiliser les versions des manifestes et construire
les packages selon le README du projet. Les variables doivent être fournies explicitement :
aucun `.env` personnel n’est chargé par le point d’entrée. Le fichier `.env.example` est un
modèle fictif, pas une configuration opérationnelle.

| Variable | Composant | Effet |
|---|---|---|
| `PG_URL` | Serveur administratif | Base dédiée explicitement sélectionnée |
| `DISTRICT_ADMIN_INTERNAL_TOKEN` | Serveur et API | Même secret interne, de 32 à 128 caractères ASCII `A-Z a-z 0-9 _ -` |
| `DISTRICT_ADMIN_HTTP_HOST` | Serveur | Loopback `127.0.0.1` par défaut |
| `DISTRICT_ADMIN_HTTP_PORT` | Serveur | Port libre automatique par défaut (`0`) |
| `DISTRICT_ADMIN_INTERNAL_URL` | API | Origine HTTP(S) fixe, sans chemin, identifiants, query ou fragment |

La migration additive `0018_district_transfer_exceptions` doit être appliquée par le runner
Prisma sur une base dédiée vérifiée. Le serveur ne migre pas au démarrage. Le rôle de service
requiert `USAGE` sur `district_admin`, `SELECT/INSERT/DELETE` sur `authorized_cog`, puis
`SELECT/INSERT/UPDATE/DELETE` sur `exception_event_outbox`. PostgreSQL exige `UPDATE` pour
verrouiller ses lignes avec `FOR UPDATE`, même lorsque le relais ne modifie pas leur contenu.
Aucun droit de modification des objets BAN n’est nécessaire.

```sh
# Compilation des dépendances internes préparées et du composant
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/ban-district-admin build
# Démarrage explicite sur une base de test dédiée
PG_URL='<URL de la base de test dédiée>' \
DISTRICT_ADMIN_INTERNAL_TOKEN='test-only-internal-token-0000000000000000' \
pnpm --filter @ban/ban-district-admin http
```

Le serveur affiche son adresse loopback et son port. Pour connecter `ban-core-api`, fournir
cette origine et le même jeton interne dans son environnement avant son démarrage. Sans ces deux
variables, les routes d’exceptions ne sont pas activées ; une configuration partielle bloque
le démarrage. Les autres routes ne sont pas réinterprétées comme un proxy libre.

Le client HTTP refuse les redirections, borne chaque appel à cinq secondes et la réponse à
2 Mio. Il ne réessaie pas automatiquement. Le pool PostgreSQL est celui de `@ban/prisma-client` ;
sa fermeture appartient au serveur lors de l’arrêt.

Une réponse perdue ou un délai dépassé laisse le résultat d’une écriture indéterminé : relire
le registre avant une reprise. La façade n’effectue aucune répétition aveugle ; un rejeu sans
changement ne crée pas de notification supplémentaire, mais ses compteurs peuvent différer.

## Recette humaine

Après migration sur une base de test neuve, la liste est vide.
Dans un second terminal à la racine du worktree, remplacer vous-même `PORT_AFFICHE` par le port
du serveur administratif. Conserver le même jeton fictif que dans le premier terminal.

```sh
# Consultation du registre neuf avec le jeton interne de recette
curl --include \
  --header 'Authorization: Token test-only-internal-token-0000000000000000' \
  'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs'
# Vérification du refus de l’accès interne sans jeton
curl --include 'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs'
```

Attendre respectivement `200` avec `response:[]`, puis `401`. Après lancement de l’API avec
les variables internes, son URL publique `/api/district/authorized/cogs` donne la même liste
sans jeton client. Un code fictif absent `96001` donne `isAuthorized:false`.

Pour terminer, arrêter les seuls processus lancés pour la recette ; retirer uniquement les
ressources de base de test identifiées par leur propre procédure de création. Aucun script
de nettoyage global ne doit être utilisé.

## Administrer et notifier

L’ajout reçoit une liste JSON non vide de codes. La façade exige le jeton client historique
de 36 caractères dans `Authorization: Token <jeton>`, configuré par `BAN_API_AUTHORIZED_TOKENS`
(plusieurs valeurs séparées par virgules). Le serveur interne exige son secret distinct ;
aucun jeton client n’est transmis au service. Réutiliser un secret public comme secret interne
bloque le démarrage de la façade. Le modèle `apps/ban-core-api/.env.example` reste fictif.

Le parseur public de 64 Kio précède le parseur général de l’API ; le serveur interne borne aussi
le flux, avec ou sans `Content-Length`. Les listes sont limitées à 1000 éléments et chaque
code doit respecter cinq chiffres ou `2A`/`2B` suivis de trois chiffres. Ces refus explicites
(`400` ou `413`) renforcent la validation historique qui ne contrôlait que le type chaîne.
Un ajout répond `201` avec `insertedCount`, `alreadyExist`, `duplicatesInRequest`.

Une transaction verrouillée sérialise les mutations concurrentes. Seuls les changements
effectifs ajoutent une notification à l’outbox dans le même COMMIT ; un échec d’enregistrement
de l’événement annule aussi le changement du registre. Un événement est produit par COG,
jamais pour un rejeu sans effet. Aucune révision BAL n’est inventée.

Le relais publie vers l’échange durable `ban.report.events`, routing key `report.event.v1`.
`BAN_REPORT_EXCHANGE` permet de sélectionner un échange distinct ; fournir aussi un broker/vhost
dédié. Le consommateur de `ban-report` déclare sa propre file. Sans consommateur routable,
la publication mandatory échoue et l’outbox est conservée. Le contrat JSON versionné du canal
est décrit dans [la topologie RabbitMQ](../../../RABBITMQ.md), sans import du métier du diffuseur.

Le relais supprime une entrée seulement après confirmation RabbitMQ. Une panne entre cette
confirmation et COMMIT peut produire un doublon avec le même identifiant : le diffuseur doit
le dédupliquer. Une confirmation de publication ne prouve pas une livraison au webhook.
Pour recevoir ces événements de gravité `info`, inclure explicitement `info` dans les statuts
de l’abonnement : les statuts historiques par défaut sont `error` et `warning`.

Dans un autre terminal à la racine du worktree, fournir `PG_URL`, `RABBITMQ_HOST`,
`RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` et le vhost dédié via `RABBITMQ_VHOST`.
Le modèle d’environnement ne démarre pas ces composants. Le relais est un processus explicite :

```sh
# Démarrage du relais des notifications du registre, sans écoute HTTP
pnpm --filter @ban/ban-district-admin exceptions:worker
```

Attendre `district-admin notifications: ready`. `notification-pending` signale une livraison
encore en attente ; aucun échec de transport n’efface son entrée.

Dans le second terminal de la recette précédente, ajouter puis consulter un code fictif :

```sh
# Ajout de l’exception fictive dans l’interface interne
curl --include --request POST \
  --header 'Authorization: Token test-only-internal-token-0000000000000000' \
  --header 'Content-Type: application/json' --data '["96001","96001"]' \
  'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs'
# Consultation de l’exception ajoutée
curl --include \
  --header 'Authorization: Token test-only-internal-token-0000000000000000' \
  'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs/96001'
```

Attendre `201` avec un ajout et un doublon, puis `200` avec `isAuthorized:true`.
Rejouer le POST : zéro ajout, un code déjà présent, aucun nouvel événement.
Une liste contenant `"invalide"` donne `400` et ne change pas le registre.
Le même POST à travers la façade nécessite le jeton client configuré, pas le secret interne.
Cette vérification de façade requiert les prérequis complets de démarrage de `ban-core-api`
décrits dans son README ; le serveur administratif seul ne les démarre pas.

Dans ce même second terminal, retirer l’exception fictive après l’ajout précédent :

```sh
# Retrait de l’exception fictive avec un doublon et un code absent
curl --include --request DELETE \
  --header 'Authorization: Token test-only-internal-token-0000000000000000' \
  --header 'Content-Type: application/json' --data '["96001","96001","96002"]' \
  'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs'
```

Attendre `200`, `deletedCount:1`, `notFound:1`, `duplicatesInRequest:1`, puis `isAuthorized:false`
en relisant `96001`. Un rejeu ne retire aucun autre code et ne crée aucun nouvel événement.
Le retrait utilise les mêmes validation, transaction, verrou et outbox que l’ajout ; il émet
`district.exception.removed`, toujours sans révision BAL. La liste publique de registre n’est
jamais une preuve que les règles de transfert sont déjà raccordées aux futures écritures BAN.
L'exécution de ce parcours humain est distincte des suites automatisées ci-dessous.

## Vérifications automatisées

Dans un terminal à la racine, après préparation des packages et sans `.env` personnel :

```sh
# Unités administratives, sans services
pnpm --filter @ban/ban-district-admin test
# Unités de la façade, sans services
pnpm --filter @ban/ban-core-api exec vitest run src/routes/district-exceptions
# Parcours PostgreSQL et HTTP sur ressources exclusivement créées et nettoyées par le harnais
RUN_DISTRICT_EXCEPTION_PIPELINE_TESTS=1 pnpm exec tsx --test tests/contracts/district-exceptions.pipeline.mts
```

Le harnais vérifie un daemon Docker local, exige l’image `postgres:17-alpine` déjà présente,
crée automatiquement un conteneur/base/rôles/ports loopback propres au test et vérifie leur
identité avant migration et écriture. Le nouveau schéma du registre est testé sur ses
prérequis minimaux isolés ; la pile complète de migrations BAN/PostGIS n’est pas rejouée ici.
Le test traverse la vraie façade et le vrai serveur interne ; il couvre refus, bornes,
rollback de l’outbox, concurrence et rejeu. Il simule la confirmation de publication :
le parcours entre services suivant vérifie séparément le transport réel.

## Qualification entre worktrees

Le harnais transversal exige un checkout compagnon de `ban-report`, fourni explicitement par
`BAN_REPORT_COMPANION_DIR`. Ses sources suivies doivent être commitées ; son SHA est affiché.
Chaque checkout doit déjà disposer de ses dépendances et packages internes construits selon
son README. Le harnais n'installe rien, ne fusionne aucune branche et ne modifie aucun compagnon.
Il démarre leurs vrais points d'entrée CLI, sans recopier ni importer le collecteur dans le test.

Dans un terminal à la racine du worktree, remplacer vous-même le chemin compagnon :

```sh
# Qualification du relais RabbitMQ et du journal réel sur deux conteneurs dédiés
RUN_DISTRICT_EXCEPTION_REPORT_TESTS=1 \
BAN_REPORT_COMPANION_DIR='/chemin/absolu/du/checkout-compagnon' \
pnpm exec tsx --test tests/contracts/district-exceptions.report.mts
```

Les images `postgres:17-alpine` et `rabbitmq:3.13-management` doivent déjà être présentes dans
un daemon Docker local Unix. Le harnais crée uniquement ses propres conteneurs avec tmpfs,
ports loopback libres, base/rôles et vhost/échange/files à noms uniques. Il vérifie leur identité
avant préparation SQL et retrait. Seules les migrations du registre et du journal sont appliquées,
sur leurs prérequis minimaux fictifs ; cela ne vérifie pas la pile complète de migrations BAN.

Le parcours traverse la façade HTTP réelle, le serveur administratif, l'outbox et le relais CLI,
puis le vrai consumer `ban-report` et son journal PostgreSQL. Il vérifie un ajout et un retrait,
l'absence de fausse révision BAL, l'outbox conservée sans file routable, le rejeu wire dédupliqué
et le rejeu HTTP sans changement.

Un second compagnon disposant du diffuseur active le dernier étage. Le harnais arrête d'abord
son collecteur précédent, applique la migration additive de livraison sur les prérequis fictifs
et lance les vrais serveur et worker du second checkout. Une exception de destination temporaire
autorise uniquement l'origine loopback et l'adresse IP du récepteur HTTP créé pour ce test.
Un abonnement technique reçoit explicitement la gravité `info` pour le code fictif `96001`.

```sh
# Qualification supplémentaire des deux notifications réelles et du rejeu sans doublon
RUN_DISTRICT_EXCEPTION_REPORT_TESTS=1 \
BAN_REPORT_COMPANION_DIR='/chemin/absolu/du/checkout-collecteur' \
BAN_REPORT_WEBHOOK_COMPANION_DIR='/chemin/absolu/du/checkout-diffuseur' \
pnpm exec tsx --test tests/contracts/district-exceptions.report.mts
```

Le récepteur doit recevoir deux POST, ajout puis retrait, et répondre `204`. Les états de
livraison doivent être persistés ; le rejeu du même événement ne doit créer ni second job ni
troisième POST. Une autre origine privée est refusée lors de la création d'abonnement.
Sans le second chemin explicite, seul ce dernier scénario est ignoré ; une qualification du
journal ne vaut donc pas une qualification du webhook.

Pour exécuter les appels `curl` de la recette humaine sur ces ressources préparées, le mode
suivant conserve les processus après ses assertions. Il affiche les origines et jetons fictifs.
Dans un second terminal, utiliser les ports affichés pour le parcours précédent ; revenir au
premier terminal et appuyer sur Entrée pour arrêter les processus et retirer leurs conteneurs.

```sh
# Préparation automatique des ressources de recette et maintien des serveurs dédiés
RUN_DISTRICT_EXCEPTION_REPORT_TESTS=1 \
BAN_REPORT_COMPANION_DIR='/chemin/absolu/du/checkout-compagnon' \
pnpm exec tsx tests/contracts/district-exceptions.report.mts --review
```

La façade montée par le harnais est celle de `ban-core-api`, avec son ordre de parseurs ;
le démarrage de l'application API complète et ses autres services n'est pas exercé ici.
