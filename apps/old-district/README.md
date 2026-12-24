# old-district

Le service `old-district` recherche le nom et le code de l’ancienne commune
dans le référentiel SQLite de `@ban-team/gazetteer`. Il reçoit les lignes
contrôlées par `ban-district-admin` sur `bal.enriched.ban-district-admin`
et publie sa réponse sur `bal.enriched.old-district`. Même sans correspondance,
cette réponse compte parmi les cinq contributions attendues par le `merger`.

Utiliser les versions de Node.js et de pnpm indiquées dans les champs
`engines` et `packageManager` du [manifeste racine](../../package.json).
Dans un terminal à la racine du dépôt, vérifier la base avec la commande suivante.

```sh
# Vérifier la structure et l'intégrité de la base sans connexion à RabbitMQ.
pnpm --filter @ban/old-district gazetteer:check
```

Le service charge le `.env` racine, sans écraser les variables déjà fournies par
l'environnement. `GAZETTEER_DB_PATH` désigne le fichier ; les chemins relatifs
sont résolus depuis la racine du service, indépendamment du répertoire courant.
Par défaut : `apps/old-district/data/gazetteer.sqlite`.

En exécution autonome hors du monorepo, fournir l'environnement au processus
ou utiliser l'option Node `--env-file=/chemin/absolu/config.env`. Le service ne
charge pas automatiquement un `.env` trouvé dans le répertoire courant.

Le worker traite un dépôt à la fois et limite chaque lot à 16 recherches
Gazetteer simultanées. Entre les lots, il rend la main à la boucle événementielle
pour que les échanges RabbitMQ puissent avancer, y compris si le Gazetteer
répond depuis son cache. L’ordre des lignes et `__balRowIndex` sont conservés.

## Rôle dans la BAL

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Coordonnées"] --> B["old-district"] --> C["Réponse au merger"]
  classDef etape fill:#70d7b3,stroke:#287962,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  class B etape
  class A,C donnee
```

Quand le Gazetteer ne trouve pas d’ancienne commune, le service renvoie quand même la
ligne. Le `merger` peut ainsi distinguer une recherche sans résultat d’une réponse
manquante.

Le worker acquitte l’entrée après la confirmation du routage de sa contribution.
Si la recherche ou sa publication échoue, il conserve l’entrée dans
`ban.old-district.dead-letter`, avec l’en-tête `old-district-failure` indiquant
`lookup` ou `publication`. L’entrée est acquittée après confirmation de ce
transfert. Si le transfert est indisponible, la remise en file de l’entrée est
différée de 30 secondes. Une entrée en file d’échec reste disponible pour
diagnostic et reprise après résolution de la cause.

## Configuration

Les options peuvent être renseignées dans le `.env` racine, dans l'environnement
de la CI ou dans `env_file`/`environment` en Docker. L'environnement fourni au
processus prime sur le `.env`.

| Variable | Valeur par défaut et rôle |
| --- | --- |
| `GAZETTEER_DB_PATH` | `data/gazetteer.sqlite`, relatif à la racine du service ; un chemin absolu est accepté. Le chemin doit désigner un fichier régulier, sans lien symbolique. |
| `GAZETTEER_DOWNLOAD_URL` | `https://adresse.data.gouv.fr/data/db/gazetteer/2024/gazetteer.sqlite` – URL directe HTTP(S), sans identifiants intégrés. Utiliser HTTPS pour les URL signées. En HTTP, les paramètres circulent en clair même si les journaux les masquent. |
| `GAZETTEER_DOWNLOAD_MODE` | `ask` en terminal interactif, `never` en CI/sans terminal. Une valeur explicite prend la priorité. |
| `GAZETTEER_DOWNLOAD_TIMEOUT_MS` | `600000` (10 minutes) pour le téléchargement, y compris le flux du corps HTTP. Entier entre 1 et 2147483647. |
| `GAZETTEER_SHA256` | Facultatif ; empreinte hexadécimale de 64 caractères, vérifiée sur la base existante et après téléchargement. |

Le mode CI est activé si `CI` est renseigné, sauf valeurs `false` ou `0`.
Une interaction exige un terminal sur l'entrée standard et la sortie d'erreur.
Le volume annoncé avant confirmation est indicatif pour la source officielle ;
celui d'un miroir personnalisé n'est pas connu avant la connexion.

Le contrôle ouvre SQLite en lecture seule et vérifie l'index, les contours et,
si `GAZETTEER_SHA256` est renseigné, l'empreinte du fichier. Il ne crée ni ne
répare de base. Le service initialise le Gazetteer avant de se connecter à
RabbitMQ. Une erreur laisse `old-district` indisponible ; les autres services
peuvent poursuivre leurs traitements. Le merger attend la contribution d’`old-district` pour publier une BAL complète.

## Préparation assistée

```sh
# Préparer les données ; le mode interactif propose le téléchargement manquant.
pnpm --filter @ban/old-district gazetteer:setup

# Autoriser explicitement le téléchargement sans terminal, notamment en CI.
GAZETTEER_DOWNLOAD_MODE=always pnpm --filter @ban/old-district gazetteer:setup
```

`GAZETTEER_DOWNLOAD_MODE` accepte `ask`, `always` et `never`. Sans configuration,
le mode est `ask` en terminal interactif et `never` en CI ou sans terminal.
`ask` ne pose jamais de question en CI ou sans terminal. Une base valide est
réutilisée sans accès réseau, même en mode `always`.

Une base invalide exige une confirmation interactive ou une commande explicite
`gazetteer:setup --replace` avec téléchargement autorisé. Le téléchargement
est effectué en flux dans un dossier temporaire voisin. La préparation valide
le fichier avant de l’installer. Si une autre préparation a remplacé la base
entre-temps, la commande s’arrête sans l’écraser. Vérifier la base en place
avant de relancer la commande, même avec `--replace`.

Arrêter `old-district` avant de remplacer son référentiel, puis le redémarrer :
l'index et le cache en mémoire ne sont pas rechargés à chaud. Une base valide
n'est jamais mise à jour automatiquement, même si le contenu de l'URL change.

```sh
# Remplacer explicitement la base, après arrêt du service, avec validation avant installation.
GAZETTEER_DOWNLOAD_MODE=always pnpm --filter @ban/old-district gazetteer:setup --replace
```

Un échec de nettoyage déclenche un avertissement et conserve le résultat de
l’installation ou l’erreur initiale. Après une interruption ou cet avertissement,
vérifier avec `gazetteer:check` quelle base est utilisable. Une fois toutes les
préparations arrêtées, supprimer uniquement les dossiers temporaires
`.gazetteer-download-*` identifiés comme abandonnés et, s’il subsiste, le
dossier vide `<chemin de la base>.replace.lock` qui bloque les remplacements.

## CI et déploiement

```sh
# Utiliser un emplacement conservé par le cache CI, puis autoriser sa préparation.
GAZETTEER_DB_PATH=/chemin/absolu/cache/gazetteer.sqlite \
  GAZETTEER_DOWNLOAD_MODE=always \
  pnpm --filter @ban/old-district gazetteer:setup

# Vérifier ensuite ce même fichier sans aucun téléchargement.
GAZETTEER_DB_PATH=/chemin/absolu/cache/gazetteer.sqlite \
  GAZETTEER_DOWNLOAD_MODE=never \
  pnpm --filter @ban/old-district gazetteer:check
```

Pour une base préinstallée, conserver `never` et renseigner son chemin. Mettre
le millésime et, si elle est utilisée, l'empreinte dans la clé du cache CI.
`--check` ne télécharge et ne remplace jamais de fichier, quel que soit le mode.
Il termine avec le code `1` si les données sont absentes ou invalides.

`pnpm dev` prépare le Gazetteer au premier plan avant de lancer les
consommateurs. Si la préparation échoue, seul `old-district` est exclu du
lancement. Préparer ensuite les données et relancer ce service explicitement.
Les lanceurs d'artefacts utilisent la même commande compilée : stockage
persistant dans `.data/old-district` en local, volume Docker nommé monté sur
`/app/data`. Ces données survivent au remplacement de `.services`.

En mode artefacts local, le chemin par défaut est
`<racine du dépôt>/.data/old-district/gazetteer.sqlite`. Pour un chemin personnalisé,
préférer un chemin absolu hors de `.services`, qui est recréé à chaque lancement.
Un chemin relatif personnalisé reste relatif à la racine du service extrait.

En mode artefacts Docker, `compose.override.yml` est copié par les workflows
existants et ajoute le volume `old-district-gazetteer` au projet Compose. La
préparation s'exécute dans un conteneur temporaire, sans démarrer RabbitMQ. Les
variables Gazetteer du lanceur priment sur celles du fichier d'environnement.
Conserver le chemin de base sous `/app/data` pour bénéficier de ce volume ;
adapter le montage si le chemin change. En utilisation directe d'une image,
monter également un volume persistant et accessible à l'utilisateur du conteneur.

Les archives contiennent la commande compilée :

```sh
# Depuis la racine d'un service extrait, vérifier les données sans tsx ni outils de développement.
node dist/gazetteer-cli.js --check

# Préparer une base manquante sans terminal, sans connexion à RabbitMQ.
GAZETTEER_DOWNLOAD_MODE=always node dist/gazetteer-cli.js
```

`pnpm dev:all` et les lancements isolés ne passent pas par la préparation globale.
Exécuter `gazetteer:setup` avant de démarrer ces consommateurs ; le service
conserve dans tous les cas son contrôle au démarrage.

Le mode dégradé ne suit pas les communes incomplètes et n'organise pas leur
retraitement. PostgreSQL/PostGIS et le rattrapage relèvent de chantiers distincts.

## Vérification

Installer les dépendances avec `pnpm install --frozen-lockfile`, y compris le
module natif SQLite utilisé par la bibliothèque Gazetteer. Construire d'abord
`@ban/rabbitmq` si les packages partagés n'ont pas encore été compilés.

```sh
# Tester les politiques et validations sans réseau ni services externes.
pnpm --filter @ban/old-district test

# Compiler avant l'intégration HTTP (petite base fictive, port loopback temporaire).
pnpm --filter @ban/old-district build
pnpm --filter @ban/old-district test:http

# Vérifier les lanceurs avec Docker et GitHub simulés, sans lancer l'infrastructure.
pnpm test:dev-start
```

## Reprise des artefacts

Si le lancement a écarté `old-district`, conserver le projet, les services
et le broker RabbitMQ d’origine. **Ne pas relancer `run-artifacts.sh`**.
Son `docker compose down` supprime le conteneur RabbitMQ. La configuration
fournie ne rattache pas ses anciennes données au nouveau conteneur.
Les contributions conservées dans MongoDB ne recréent pas les messages perdus.
Après un échec de préparation, le lanceur crée le dossier vide
`.services/.old-district-paused` pour bloquer sa relance depuis ce répertoire.
Cette protection locale ne couvre ni un autre dossier ni les commandes Docker directes.

Vérifier que `old-district` est arrêté et que la file `ban.old-district`
existe toujours sur ce broker. Rétablir le Gazetteer dans le stockage utilisé
au premier lancement. Conserver les mêmes variables exportées et remplacer
`CHEMIN_ENV` par le fichier d’environnement de ce lancement. Dans un terminal
Bash à la racine du dépôt, choisir uniquement le mode utilisé à l’origine.

### Mode Docker

```bash
# Configuration du projet existant et du volume du Gazetteer
compose=(docker compose --env-file CHEMIN_ENV -f docker-compose.infra.yml
  -f .services/docker-compose.ban.generated.yml
  -f .services/apps/old-district/compose.override.yml)

# Contrôle du fichier et démarrage du seul consommateur en cas de succès
"${compose[@]}" run --rm --no-deps old-district node dist/gazetteer-cli.js --check &&
  "${compose[@]}" up -d --no-deps old-district
```

### Mode local

Conserver le chemin initial si la base se trouve ailleurs que dans le dossier
par défaut indiqué ci-dessous.

```bash
# Contrôle et démarrage au premier plan avec les artefacts déjà extraits
(
  export GAZETTEER_DB_PATH="$PWD/.data/old-district/gazetteer.sqlite"
  export GAZETTEER_DOWNLOAD_MODE=never
  node --env-file=CHEMIN_ENV .services/apps/old-district/dist/gazetteer-cli.js --check &&
    node --env-file=CHEMIN_ENV .services/apps/old-district/dist/index.js
)
```

Vérifier le retour du consommateur, la diminution des messages en attente,
la file d’échec et la publication finale pour chaque dépôt concerné. Si le
broker a été recréé, identifier les dépôts incomplets et organiser le redépôt
de ceux dont les messages ont été perdus.

Après vérification de la publication des dépôts concernés et une fois les
files vidées, vous pouvez autoriser un prochain lancement complet. Dans un
terminal à la racine du dépôt, exécuter la commande suivante.

```bash
# Levée du blocage local sans arrêt des services
rmdir .services/.old-district-paused
```

## Vérification manuelle

Cette recette isolée vérifie la contribution d’`old-district`. Elle ne
déclenche pas l’écriture d’une BAL. Préparer les dépendances du dépôt, un
[Gazetteer vérifié](data/README.md) et un courtier RabbitMQ jetable sur un
port local dédié, sans les autres services. Utiliser les
variables `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER` et
`RABBITMQ_PASSWORD` du broker de recette.

Terminal du dépôt, à la racine.

```sh
# Compilation de la topologie RabbitMQ et du service
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/old-district build

# Démarrage du worker compilé depuis son dossier de données
(cd apps/old-district && node dist/index.js)
```

Dans le client RabbitMQ de recette, créer une file temporaire et la lier à
`ban.pipeline` avec la clé `bal.enriched.old-district` pour recevoir la réponse.
À la place du service administratif, publier un message JSON de type
`application/json` sur `ban.pipeline`, avec la clé `bal.enriched.ban-district-admin` et le corps
suivant.

```json
{"id":"recette-fictive","rows":[{"__balRowIndex":0,"long":"2.5","lat":"48.5"},{"__balRowIndex":1}]}
```

Dans la file temporaire, vérifier la réception d’une contribution contenant les
deux lignes dans le même ordre, puis l’acquittement de l’entrée. Pour le cas
d’erreur, publier le même message avec un nouvel identifiant fictif et remplacer
`"2.5"` par `"Infinity"`. Vérifier l’absence de contribution pour cet identifiant
et la présence du message dans `ban.old-district.dead-letter`. L’en-tête
`old-district-failure` doit avoir la valeur `lookup`.

Arrêter le worker, puis supprimer le broker et les volumes créés pour la
recette. La procédure conserve le référentiel public installé en lecture.
