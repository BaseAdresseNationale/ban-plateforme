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

Le contrôle ouvre SQLite en lecture seule et vérifie l'index, les contours et,
si `GAZETTEER_SHA256` est renseigné, l'empreinte du fichier. Il ne crée ni ne
répare de base. Le service initialise le Gazetteer avant de se connecter à
RabbitMQ. Une erreur laisse `old-district` indisponible ; les autres services
peuvent continuer et produire des résultats partiels, sans rattrapage automatique.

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

`pnpm dev` prépare le Gazetteer au premier plan avant de lancer les
consommateurs. Si la préparation échoue, seul `old-district` est exclu du
lancement. Préparer ensuite les données et relancer ce service explicitement.
Les lanceurs d'artefacts utilisent la même commande compilée : stockage
persistant dans `.data/old-district` en local, volume Docker nommé monté sur
`/app/data`. Ces données survivent au remplacement de `.services`.

```sh
# Tester les politiques et validations sans réseau ni services externes.
pnpm --filter @ban/old-district test

# Compiler avant l'intégration HTTP (petite base fictive, port loopback temporaire).
pnpm --filter @ban/old-district build
pnpm --filter @ban/old-district test:http

# Vérifier les lanceurs avec Docker et GitHub simulés, sans lancer l'infrastructure.
pnpm test:dev-start
```
