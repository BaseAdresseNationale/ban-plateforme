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
À défaut d’URI, `MONGO_HOST`, `MONGO_PORT` et les éventuels `MONGO_USER`/`MONGO_PASSWORD`
construisent une URI MongoDB standard. Fournir l’URI complète pour un replica set ou SRV.
Aucune URI ni erreur brute de connexion n’est journalisée. Un rôle MongoDB de lecture
sur `lookupAliases`, `lookupManifests` et `lookupDocuments` suffit au lookup ; l’API ne
crée ni index ni collection, et n’écrit pas ces documents.

Le port est `BAN_CORE_API_PORT`, puis `PORT`, puis `3000`. `BAN_CORE_API_HOST` conserve
par défaut l’écoute historique sur `0.0.0.0` ; utiliser `127.0.0.1` pour une recette locale.
Le port `0` réserve automatiquement un port libre dans les harnais explicites.

```sh
# Installation des dépendances aux versions verrouillées
pnpm install --frozen-lockfile
# Génération du client Prisma existant, sans migration ni requête métier
pnpm db:generate
# Construction des dépendances et de l’API
pnpm build:packages
pnpm --filter @ban/ban-core-api build
# Démarrage de l’API usuelle avec les variables de l’environnement dédié
pnpm --filter @ban/ban-core-api dev
```

Attendre `[ban-core-api] ready`. L’API vérifie ses connexions avant l’écoute et ferme ses
clients lors de `Ctrl+C`. Aucun worker, référentiel ou pipeline n’est démarré par le lookup.
Les procédures de publication de données fictives appartiennent au writer 19.1 ; un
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
est borné à mille alias : un dépassement est une indisponibilité, jamais un résultat tronqué.
La validation JSON est itérative, sans seuil de profondeur ou de nombre de valeurs
supplémentaire à la limite BSON vérifiée par le writer avant publication.

## Recette humaine

**Statut : proposée, non exécutée sur une publication Mongo à cet incrément.** Préparer
une publication entièrement fictive du writer 19.1 dans une infrastructure jetable dédiée.
Aucune base existante ou restaurée, aucun worker partagé, aucun référentiel réel.
Les UUID ci-dessous sont synthétiques ; remplacer les alias par ceux effectivement
publiés par votre recette si votre BAL fictive emploie d’autres identifiants.

Dans un second terminal à la racine, garder l’API dédiée active et adapter son port :

```sh
# URL de l’API de recette locale uniquement
export LOOKUP_REVIEW_URL='http://127.0.0.1:3000'
# Lecture de la commune fictive puis du même objet par son UUID BAN
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001"
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/00000000-0000-4000-8000-000000096001"
# Lecture de la voie et de l’adresse fictives par leurs alias dépréciés
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001_a001"
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001_a001_00012"
# Vérification d’un alias absent et d’un paramètre query non pris en charge
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/alias-fictif-absent"
curl --include "$LOOKUP_REVIEW_URL/api/lookup/v1/96001?latest=true"
```

Attendre quatre réponses `200` avec les types `commune`, `voie` et `numero`, sans enveloppe
supplémentaire ; les deux lectures de commune doivent porter le même `banId`. Le cas
absent répond `404`, le paramètre inconnu `400`, sous forme `{code,message}`. Pour une
valeur comportant accents, espaces ou ponctuation, encoder l’identifiant avec
`encodeURIComponent` dans votre client. Le lookup ne normalise pas l’identité fournie. Comme le producteur target-key, il refuse
uniquement les contrôles ASCII U+0000–U+001F et U+007F. Les autres caractères Unicode,
y compris un suffixe C1 fictif U+0085, restent accessibles par leur URL encodée.

Arrêter seulement les processus de cette recette, puis supprimer les seuls conteneurs,
volumes ou dossiers créés et identifiés pour elle. La lecture elle-même ne crée aucune
ressource MongoDB. Ne pas nettoyer une infrastructure partagée depuis cette procédure.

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
```

Le second harnais crée uniquement son port loopback et son dossier temporaire, puis les
ferme/supprime. Il teste le démarrage effectif de l’API, les trois représentations, les
alias UUID/legacy, les erreurs, les montages BAL/exports/rapports et l’arrêt idempotent.
Il ne prétend pas faire tourner un serveur MongoDB ou les workers métier.

Qualification de cet incrément sous Node.js 24.11.1 et pnpm 10.12.4 : installation figée
hors ligne, génération Prisma sur URL fictive sans connexion, build complet, **89 tests
API** et **4 scénarios HTTP réels** réussis. Le parcours enrichissements → publication
Mongo → réponse HTTP reste à qualifier après l’incrément runtime du writer 19.1.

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

Les routes BAL, FULL/DIFF v0.4 streaming et rapports d’exports gardent leurs montages.
La stack signalements E.1–E.5 et la PR santé #826 restent parallèles ; elles ne sont pas
recopiées dans ce lot et gardent leurs points d’extension.
