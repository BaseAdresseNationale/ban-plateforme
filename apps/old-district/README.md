# old-district

Enrichit les adresses avec le nom et le code de leur ancienne commune, à partir
du référentiel SQLite de `@ban-team/gazetteer`.

Node.js 24+ et pnpm 10.12.4 sont requis. Depuis la racine du dépôt :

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
| `GAZETTEER_DOWNLOAD_URL` | `https://adresse.data.gouv.fr/data/db/gazetteer/2024/gazetteer.sqlite` ; URL directe HTTP(S), sans identifiants intégrés. Une URL signée est possible ; sa query n'est pas journalisée. |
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
est effectué en flux dans un dossier temporaire voisin ; validation puis
installation seulement si le fichier est exploitable. Un échec conserve la
base existante et supprime les temporaires de cette exécution.

Arrêter `old-district` avant de remplacer son référentiel, puis le redémarrer :
l'index et le cache en mémoire ne sont pas rechargés à chaud. Une base valide
n'est jamais mise à jour automatiquement, même si le contenu de l'URL change.

```sh
# Remplacer explicitement la base, après arrêt du service, avec validation avant installation.
GAZETTEER_DOWNLOAD_MODE=always pnpm --filter @ban/old-district gazetteer:setup --replace
```

Une coupure brutale du processus ou de la machine peut laisser un dossier
`.gazetteer-download-*` voisin. Il n'est jamais utilisé comme base ; le supprimer
manuellement après avoir vérifié qu'aucune préparation n'est en cours.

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

## Vérification manuelle

Prérequis de la recette de stack : dépendances du dépôt installées, [Gazetteer
public 2024](data/README.md) dans `apps/old-district/data`, RabbitMQ jetable sur
un port loopback dédié et merger configuré sur ce même broker. Utiliser les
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

Dans le client RabbitMQ de recette, publier un message JSON de type
`application/json` sur `ban.pipeline`, avec la clé `bal.parsed` et le corps
suivant.

```json
{"id":"recette-fictive","rows":[{"__balRowIndex":0,"long":"2.5","lat":"48.5"},{"__balRowIndex":1}]}
```

Vérifier la réception d’une contribution contenant les deux lignes dans le même
ordre, puis l’acquittement de l’entrée. Pour le cas d’erreur, publier le même
message avec un nouvel identifiant fictif et remplacer `2.5` par `Infinity`.
Vérifier l’absence de contribution pour cet identifiant et la présence du
message dans `ban.old-district.dead-letter`, avec l’en-tête `lookup`.

Arrêter le worker, puis supprimer le broker et les volumes créés pour la
recette. La procédure conserve le référentiel public installé en lecture.
