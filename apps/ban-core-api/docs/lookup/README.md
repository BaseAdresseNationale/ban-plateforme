# Lookup V1 — exploitation et vérification

Le lookup retourne directement les documents V1 préparés par le writer : commune et
voies, voie/lieu-dit et numéros, adresse avec voie et commune. Son rôle est la lecture,
jamais la reconstruction. Le contrat HTTP est dans [OpenAPI](openapi.yaml).
Le [contrat Mongo du writer](../../../ban-core-writer/src/lookup/read-contract.md)
décrit la publication par manifeste et les documents immuables.

## Configuration et démarrage

Depuis un terminal à la racine du worktree, utiliser Node.js et pnpm aux versions du
[manifeste racine](../../../../package.json), des dépendances figées et les packages
internes construits. Le démarrage usuel requiert toujours les configurations PostgreSQL
et RabbitMQ des routes BAL/exports/rapports, même si le lookup ne les consulte jamais.
Le chargement existant de configuration `.env` est réservé au démarrage explicite ; les
modules du routeur et de la fabrique n’en chargent aucun à l’import.

Le lookup utilise `MONGO_URI` et la base explicitement sélectionnée par `MONGO_DB`.
Le nom de base accepte les lettres ASCII, les chiffres, le tiret et le trait de soulignement.
Configurez une `MONGO_URI` explicite par service vers le même cluster et la même
base, avec les droits propres à chacun. Pour une URI standard à un seul serveur,
veillez à la cohérence de `MONGO_HOST` et `MONGO_PORT` avec cette destination.
Sans URI, l’API construit une URI standard (`mongodb://`) à partir de ces deux
variables, y compris si `MONGO_USER` et `MONGO_PASSWORD` sont renseignés. Dans ce
dernier cas, le writer historique utilise une URI SRV (`mongodb+srv://`) et la
résolution DNS peut donc le diriger vers un autre serveur.

Aucune URI ni erreur brute de connexion n’est journalisée. Un rôle MongoDB de lecture
sur `lookupAliases`, `lookupManifests` et `lookupDocuments` suffit au lookup ; l’API ne
crée ni index ni collection, et n’écrit pas ces documents.

Le port est `BAN_CORE_API_PORT`, puis `PORT`, puis `3000`. `BAN_CORE_API_HOST` conserve
par défaut l’écoute historique sur `0.0.0.0` ; utiliser `127.0.0.1` pour une recette locale.
Le port `0` réserve automatiquement un port libre dans les harnais explicites.

Avec le lanceur d’artefacts en mode Docker, `BAN_CORE_API_PORT` désigne le port
hôte (3001 par défaut). Le conteneur écoute toujours sur 3000. En mode local et
Docker, ce lanceur transmet `MONGO_DB` (par défaut `ban`, même avec une URI).
Les artefacts Docker de l’API et du writer reçoivent la même base. Le lanceur
refuse avant démarrage une valeur de `MONGO_DB` du terminal qui contredit
le fichier choisi. Utilisez des artefacts compatibles et indiquez explicitement
la base souhaitée. Le lancement ne garantit pas que l’API
est prête. Le plan de production utilise `PORT` pour les deux côtés du mappage
et exige une base explicite dans la configuration de l’API.

```sh
# Installation des dépendances aux versions verrouillées
pnpm install --frozen-lockfile
# Génération sans connexion avec une URL fictive limitée à cette commande
PG_URL='postgresql://fixture:fixture@127.0.0.1:1/lookup_fixture' pnpm db:generate
# Construction des dépendances et de l’API
pnpm build:packages
pnpm --filter @ban/ban-core-api build
# Démarrage de l’API usuelle avec les variables de l’environnement dédié
pnpm --filter @ban/ban-core-api dev
```

Le message `[ban-core-api] ready` confirme uniquement l’ouverture du port HTTP.
Le [mode dégradé](../../README.md#disponibilité-partielle) maintient le lookup
disponible si PostgreSQL ou RabbitMQ est inaccessible. Seules les demandes de santé
et les routes d’export sollicitent PostgreSQL. Une réponse saine de `/health`
ne garantit pas qu’une publication soit visible dans MongoDB.
L’API ferme ses clients lors de `Ctrl+C`. Aucun worker, référentiel ou pipeline n’est démarré par le lookup.
La publication de données fictives relève du
[writer](../../../ban-core-writer/README.md) ; un
MongoDB vide n’est pas un succès de publication et donne une absence de résultat.

## Cohérence des lectures

L’API cherche les alias, lit le manifeste des communes candidates puis sélectionne
le document immuable de la version active. Plusieurs alias vers le même document sont
dédoublonnés ; plusieurs objets actifs ne sont jamais départagés arbitrairement.
Chaque réponse provient d’un payload entier et vérifié, sans fragments issus d’autres
versions. Une ancienne version encore retenue reste cohérente et peut terminer sa lecture.

Si la bascule a croisé le scan des alias ou si un nettoyage a supprimé le document
sélectionné, toute la lecture est reprise, au maximum trois fois. Un objet simplement
supprimé reste absent ; une version toujours introuvable est indisponible. Les lectures
Mongo utilisent le primaire et un délai serveur de cinq secondes par requête. Le scan
est borné à mille alias, toutes versions préparées ou obsolètes comprises : un dépassement
est une indisponibilité, jamais un résultat tronqué.
Un Ban-ID de commune présent dans le résultat doit correspondre au manifeste sélectionné.
Une contradiction rend le résultat indisponible (HTTP `503`).
La validation JSON est itérative, sans seuil de profondeur ou de nombre de valeurs
supplémentaire à la limite BSON vérifiée par le writer avant publication.

## Recette humaine

**Version avec deux contributions simulées exécutée le 19 décembre 2026** sous Node.js 26.15.0 et pnpm 12.29.0.
Les six requêtes ont répondu `200`, `200`, `200`, `200`, `404` et `400`. Les
représentations, les comptages, les enveloppes d’erreur et la suppression des trois
conteneurs dédiés ont été vérifiés.

Dans un terminal à la racine d’un worktree sans `.env` personnel, disposer de Docker local
et des images locales `postgis/postgis:17-3.4`, `rabbitmq:3.13-management`, `mongo:6`.
La recette ne télécharge aucune image ni référentiel. Préparer les dépendances
et le client Prisma dans ce terminal avant de lancer la recette.

```sh
# Installation et génération Prisma sans connexion à une base existante
pnpm install --frozen-lockfile
PG_URL='postgresql://fixture:fixture@127.0.0.1:1/lookup_fixture' pnpm db:generate
pnpm build
# Création automatique des ressources fictives et lancement du parcours complet
pnpm --filter @ban/ban-core-api lookup:recipe
```

Le mode recette crée trois conteneurs dédiés avec ports loopback libres et stockage tmpfs,
une base fictive, un utilisateur Mongo limité à `find` sur les trois collections de lecture,
et un dossier temporaire possédé pour l’API et ses éventuels uploads. Les noms, labels et
ID sont vérifiés avant écriture et nettoyage. Il migre et initialise ses propres données,
transmet le [CSV fictif](../../test/fixtures/lookup-bal.csv) au parseur et exécute les
consommateurs postal, administratif et target-key. Le merger attend les cinq contributions.
Le writer publie les objets BAN avant la projection Lookup, puis l’API reste disponible
pour les observations humaines.
Les services compilés `beautifier` et `old-district` traitent le même message. Le test crée
un Gazetteer SQLite temporaire dont le contour fictif est hors de la zone de la BAL.
Aucun token ou secret personnel n’est nécessaire ; les identifiants de test sont générés
et confinés aux seules ressources jetables.

Dans un second terminal à la racine, garder l’API dédiée active et adapter son port :

```sh
# URL de l’API de recette locale uniquement
export LOOKUP_REVIEW_URL='http://127.0.0.1:PORT_AFFICHE'
# Lecture de la commune fictive
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001"
# Lecture de la voie et de l’adresse fictives par leurs alias dépréciés
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001_a001"
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001_a001_00012"
# Lecture du lieu-dit fictif isolé par son UUID BAN
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/00000000-0000-4000-8000-000000096005"
# Vérification d’un alias absent et d’un paramètre query non pris en charge
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/alias-fictif-absent"
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001?latest=true"
```

Attendre quatre réponses `200` avec les types `commune`, `voie`, `numero` et `lieu-dit`, sans
enveloppe supplémentaire : population 42, deux numéros uniques, une voie et un lieu-dit pour
la commune ; deux positions pour le premier numéro ; aucun numéro dans le lieu-dit. Le cas
absent répond `404`, le paramètre inconnu `400`, sous forme `{code,message}`. Pour une
valeur comportant accents, espaces ou ponctuation, encoder l’identifiant avec
`encodeURIComponent` dans votre client. Les alias legacy ne sont pas normalisés. Les UUID
BAN rejoignent leur forme canonique minuscule historique, sans changer leur identité.
Comme le producteur target-key, le lookup refuse
uniquement les contrôles ASCII U+0000–U+001F et U+007F. Les autres caractères Unicode,
y compris un suffixe C1 fictif U+0085, restent accessibles par leur URL encodée.

Revenir au premier terminal et utiliser `Ctrl+C`. Attendre les journaux de suppression des
trois conteneurs par ID vérifié. Les processus, leurs connexions et le dossier temporaire
de l’API sont également nettoyés. Ne pas lancer un nettoyage global Docker. La lecture
elle-même ne crée aucune ressource MongoDB.

### Disponibilité partielle

Recette manuelle proposée. Dans un terminal à la racine d’une copie isolée sans
configuration personnelle, démarrez l’API avec les seuls services jetables de votre
recette. Pour simuler la coupure de RabbitMQ sans agir sur un service, démarrez
l’API avec le port réservé à un broker dédié encore arrêté. Vérifiez le nom, le
label et l’affectation du port loopback avant tout démarrage. Les deux bases
de recette doivent être disponibles et le port HTTP lié à `127.0.0.1`.

Depuis un second terminal, remplacez `PORT` par le port d’écoute indiqué par l’API.

```sh
# Contrôle de la vivacité, des dépendances et d’un refus de dépôt
export BASE='http://127.0.0.1:PORT'
curl -i "$BASE/ping"
curl -i "$BASE/health"
curl -i -H 'Content-Type: text/plain' --data 'commune_insee;numero' "$BASE/bal/text"
# Consultation de la commune de recette
curl -i "$BASE/api/lookup/v1/96001"
```

Attendez `pong`, une santé dégradée signalant `rabbitmq`, un dépôt refusé avec
503 et une consultation qui répond 200 ou 404 suivant les données publiées.
Démarrez votre seul broker de recette. Répétez la consultation de `/health`
jusqu’au retour à 200, sans relancer l’API. Arrêtez l’API avec `Ctrl+C` et
retirez uniquement les ressources de cet essai après vérification de leur identité.

## Vérifications automatisées

Les unités et contrats sont homonymes aux modules concernés : validation du payload,
lecture versionnée, routeur, configuration, import et fabrique Express. Ils n’ouvrent
aucune connexion ou écoute à l’import. Les suites héritées d’exports exigent les variables
fictives de la CI ; elles ne doivent pas charger une configuration personnelle.

```sh
# Unités API et contrats HTTP/OpenAPI avec l’environnement fictif de la CI
pnpm --filter @ban/ban-core-api test
# HTTP réel sur loopback éphémère, avec adaptateurs Mongo et routeurs legacy simulés
pnpm --filter @ban/ban-core-api test:lookup:http
# Parcours combiné sur PostGIS/RabbitMQ/Mongo neufs dédiés, avec le CSV fictif
pnpm --filter @ban/ban-core-api test:lookup:pipeline
# Coupures et rétablissements sur trois services jetables réservés à l’essai
pnpm --filter @ban/ban-core-api test:lookup:availability
```

Le dernier script définit uniquement pour ce test `RUN_LOOKUP_AVAILABILITY_TESTS=1`.
Il reprend les prérequis Docker et de compilation de la recette humaine. Les coupures
TCP concernent exclusivement les liaisons de l’API vers ses trois services. Les
processus de traitement continuent de fonctionner. L’essai couvre le démarrage sans
aucune dépendance accessible, les reprises séparées et le refus d’une demande
d’export sans file destinataire et la lecture du rapport avec le jeton du refus.
Il ne redémarre ni les bases ni le broker.

Les deux suites avec conteneurs enregistrent le nettoyage avant le démarrage.
En cas de délai dépassé, de SIGINT ou de SIGTERM, elles demandent l’arrêt de
l’initialisation et attendent la libération des ressources qui leur appartiennent.
Un arrêt forcé par SIGKILL reste hors de portée de ce mécanisme.

Le second harnais crée uniquement son port loopback et son dossier temporaire, puis les
ferme/supprime. Il teste le démarrage effectif de l’API, les trois représentations, les
alias UUID/legacy, les erreurs, les montages BAL/exports/rapports et l’arrêt idempotent.
Il ne prétend pas faire tourner un serveur MongoDB ou les workers métier.

Qualification le 19 décembre 2026 sous Node.js 26.15.0 et pnpm 12.29.0 :
installation verrouillée, génération Prisma sur URL fictive, build et vérification des
types du workspace, 132 tests unitaires API, 4 scénarios HTTP et 6 scénarios du parcours
complet.
Le parcours complet couvre les enrichissements réellement exécutés, les UUID en casses
mixtes regroupés en un objet à plusieurs positions, les collisions legacy, le rejeu, un
alias C1 effectivement généré, une panne postale et sa reprise, le refresh administratif,
et une BAL portant deux communes avec panne/reprise. Il vérifie un rôle Mongo limité à
la lecture des trois collections et l’absence de connexion PostgreSQL du processus API
pendant le lookup. Le parseur, le merger, le writer et l’API démarrent depuis leurs
entrées compilées, comme `beautifier` et `old-district`. Ce test transversal vérifie les
raccordements entre consommateurs, publication versionnée et réponse HTTP.

Pour le rejeu, le harnais compare les identifiants et les clés de ciblage reçus
deux fois. Il attend les cinq contributions et les acquittements du merger,
puis contrôle sa quarantaine, l’unicité de la publication et la version visible.
La création et le démarrage des conteneurs sont séparés. En cas de perte de la
réponse de création, le nettoyage recherche le nom et le label uniques de l’essai
et vérifie à nouveau l’identité du conteneur avant suppression.

Les tests hérités des exports nécessitent les variables fictives de
[la CI](../../../../.github/workflows/code-quality.yml), sur `127.0.0.1:1` : aucun service
n’est contacté par les unités. Les intégrations s’activent uniquement par leurs commandes
explicites ; elles vérifient l’absence de `.env` personnel avant de créer leurs ressources.

## Compatibilité et écarts retenus

Référence : comportement effectif BAN/ID-Fix `origin/master` `a4734617`, pas ses seuls
exemples Swagger. Les formes V1 et la réponse directe sont conservées. Les différences
de préparation géographique/statistique sont documentées auprès du writer ; l’API n’en
introduit aucune nouvelle et ne compense pas une préparation manquante.

- La route livrée est `/api/lookup/v1/:id`. L’ancienne `/lookup/:id`, V2 et un alias
  vers la version la plus récente ne sont pas exposés.
- Les identifiants legacy sont dépréciés et attribués à la BAL active. Les anciennes
  URL et l’attribution exacte d’anciennes BAL ne sont pas conservées. Les UUID BAN
  et clés de ciblage restent distincts.
- La classification historique par longueur/séparateurs est abandonnée : un alias
  borné inconnu répond `404` générique, tandis qu’une syntaxe invalide répond `400`.
  Les erreurs gardent `{code,message}` ; une panne Mongo ou une incohérence répond
  `503`, sans exposer de diagnostic interne.
  Si seuls des alias inactifs subsistent, le lecteur fait trois tentatives. Il renvoie
  `404` si les deux derniers relevés confirment l’absence sur les mêmes versions
  communales et `503` si les bascules empêchent de la confirmer.

Les routes BAL, FULL/DIFF v0.4 streaming et rapports d’exports gardent leurs montages.
Les fonctionnalités de signalement et de santé sont indépendantes du lookup
et conservent leurs points d’extension.
