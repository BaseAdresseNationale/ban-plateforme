# BAN-Plateforme

BAN-Plateforme assure l’intégration, l’enrichissement, la conservation et la
diffusion des données de la Base Adresse Nationale. Elle traite notamment les
fichiers BAL au moyen de services spécialisés, coordonnés par un système de
messagerie (*message broker*).

Une base de données relationnelle conserve les objets BAN et leur historique ;
une base de données NoSQL stocke leurs représentations documentaires.
Les données sont mises à disposition sous forme d’exports ou par API.

## Sommaire

- [Démarrer en local](#démarrer-en-local)
- [Configuration de Biome](#configuration-de-biome)
- [Architecture du monorepo](#architecture-du-monorepo)
- [Clés de ciblage](#clés-de-ciblage)

- [Service postal](#service-postal)

- [Contexte administratif](#contexte-administratif)
- [Parcours d’un fichier BAL](#parcours-dun-fichier-bal)
- [Exports asynchrones](#exports-asynchrones)
- [Base PostgreSQL et migrations](#base-postgresql-et-migrations)
- [Tests et qualité](#tests-et-qualité)
- [Exécution des artefacts CI](#exécution-des-artefacts-ci)
- [Documentation complémentaire](#documentation-complémentaire)

## Démarrer en local

### 1. Préparer les outils et récupérer le projet

Prérequis : **Node.js 24 ou supérieur**, **pnpm 10.12.4** selon le manifeste,
Docker avec Compose et un terminal Bash pour les scripts de lancement.
Docker Desktop convient sur macOS ; sous Windows, utiliser un environnement Bash
adapté, par exemple WSL, avec Docker accessible.

Dans un nouveau terminal, placez-vous dans votre dossier de travail, puis lancez :

```sh
# Récupération du dépôt dans le dossier ban-platform
git clone https://github.com/BaseAdresseNationale/ban-plateforme.git ban-platform
cd ban-platform
```

La version courante du projet est maintenue sur **`main`**. Sélectionnez cette
branche avant de poursuivre :

```sh
# Sélection de la version courante
git switch main
# Installation des dépendances verrouillées
pnpm install --frozen-lockfile
```

Conservez ce terminal **à la racine du dépôt** pour les étapes suivantes.

### 2. Configurer l’environnement

Dans le même terminal, à la racine du dépôt, lancez l’assistant développeur :

```sh
# Création ou mise à jour guidée du fichier .env local
pnpm env:setup
```

Choisissez le parcours **1 — guidé** pour renseigner les variables manquantes
par groupe, ou **2 — valeurs par défaut** pour adopter les valeurs proposées
par `.env.example`. Dans les deux cas, une confirmation précède l’écriture.
`Ctrl+C` ou un refus de confirmation annule la préparation.

L’assistant conserve les valeurs existantes, les commentaires et les variables
locales inconnues du modèle. Les valeurs présentes mais vides ne sont complétées
qu’avec votre accord. En mode guidé, vous pouvez également activer les options
commentées d’un groupe ; sinon, elles restent facultatives.

Les URI de connexion manquantes sont calculées à partir des paramètres saisis ;
les URI déjà présentes restent inchangées. Les mots de passe et autres secrets
sont masqués pendant la saisie. L’assistant ne démarre aucun service, ne teste
aucune connexion et ne télécharge aucun référentiel.

Cette commande nécessite un terminal interactif et cible le `.env` à la racine
du projet. Elle est destinée au développement local ; elle refuse une entrée
redirigée plutôt qu’écrire sans interaction. Pour consulter son aide :

```sh
# Affichage de l’aide, sans lecture ni écriture de la configuration locale
pnpm env:setup --help
```

Une configuration manuelle reste possible : si `.env` n’existe pas, copiez
`.env.example` vers `.env`, puis adaptez les valeurs. Le modèle reste la
référence des variables disponibles, y compris les options facultatives.

Comparez votre configuration avec
[`.env.example`](./.env.example). Ajustez notamment :

| Ensemble | Variables à vérifier |
| --- | --- |
| PostgreSQL | `PG_HOST`, `PG_PORT`, `PG_DB`, `PG_USER`, `PG_PASSWORD`, `PG_URL` et `PG_URI` |
| MongoDB | `MONGO_HOST`, `MONGO_PORT`, `MONGO_DB` et `MONGO_URI` |
| RabbitMQ | `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` et `RABBIT_URL` |
| Stockage des exports | `EXPORT_STORAGE`, `EXPORT_S3_*`, `RUSTFS_*` si stockage S3 local |

**Les URI ne sont pas recalculées quand vous changez une variable isolée.**
Par exemple, modifier `PG_USER` ou `PG_DB` impose aussi de vérifier `PG_URL` et
`PG_URI`. Les identifiants, la base et le port doivent désigner le même environnement.
Les valeurs du modèle sont destinées au développement et doivent être adaptées.

### 3. Générer Prisma et construire les packages partagés

```sh
# Génération du client à partir du schéma Prisma, sans migration
pnpm db:generate
# Construction des packages utilisés par les applications
pnpm build:packages
```

Ces étapes préparent le code généré et les modules exportés depuis `dist/`.
La génération du client ne crée pas le schéma PostgreSQL et ne remplace pas
l’initialisation de la base.

### 4. Démarrer l’infrastructure

Avec Docker démarré :

```sh
# Démarrage de PostgreSQL, MongoDB, RabbitMQ, RustFS et des interfaces locales
pnpm dev:infra:up
```

Le script attend les contrôles de santé des services principaux. Cette étape
ne démarre pas les applications Node et n’initialise pas le schéma BAN.

### 5. Initialiser une base locale neuve

Pour une **première installation locale**, après vérification de la destination
dans `.env` :

```sh
# Initialisation du schéma BAN et application des migrations Prisma
pnpm dev:infra:init
```

Le script charge `ban_schema.sql` si la table `ban.district` est absente, puis
exécute le bootstrap Prisma : reconnaissance de la baseline, migrations restantes
et génération du client. Ce contrôle de présence n’est pas un audit complet
de compatibilité du schéma.

Pour une base existante ou restaurée, choisissez d’abord le parcours du
[guide des migrations](packages/prisma-client/migration.md) et du
[guide après restauration](documentation/postgresql/mise-a-niveau-apres-restauration.md).

### 6. Préparer le Gazetteer

Le service `old-district` utilise un référentiel externe, **`gazetteer.sqlite`**,
qui n’est pas inclus dans Git. Dans votre navigateur, ouvrez le
[répertoire du millésime 2024](https://adresse.data.gouv.fr/data/db/gazetteer/2024)
et téléchargez le fichier `gazetteer.sqlite`.

Dans le terminal conservé à la racine du dépôt :

```sh
# Création du dossier de données, s’il n’existe pas encore
mkdir -p apps/old-district/data
```

Copiez ensuite le fichier téléchargé dans ce dossier, avec ce nom exact :

```text
apps/old-district/data/gazetteer.sqlite
```

Le chemin `./data/gazetteer.sqlite` utilisé par le service est relatif à
`apps/old-district/`. La commande ci-dessus crée seulement le dossier : elle
ne télécharge et ne copie aucun fichier.

Sans ce référentiel, `old-district` ne peut pas démarrer correctement ; les
autres services peuvent continuer et produire des résultats partiels.
Installez le fichier avant de démarrer les applications.

### 7. Démarrer les applications

```sh
# Démarrage des applications Node en mode développement avec rechargement
pnpm dev
```

Le lanceur redemande le démarrage de l’infrastructure, puis exécute les scripts
`dev` disponibles dans les applications et packages. Gardez ce terminal ouvert ;
utilisez un **nouveau terminal à la racine** pour les commandes de contrôle.

L’API utilise généralement `http://localhost:3000`. Un service doit être vérifié
par ses logs et ses points de contrôle : le lanceur ne garantit pas à lui seul
la disponibilité de tous les consommateurs ni la réussite d’un import BAL.

### Démarrage quotidien et arrêt

Après une modification des dépendances ou du schéma Prisma, reprenez les étapes
de préparation concernées. Si l’environnement est déjà préparé, lancez `pnpm dev`.

Pour arrêter les processus de développement, utilisez `Ctrl+C` dans le terminal
qui les exécute. Dans un autre terminal, à la racine :

```sh
# Arrêt et suppression des conteneurs de développement, sans suppression des volumes
pnpm dev:infra:down
```

Cette dernière commande ne gère pas les processus Node lancés dans d’autres terminaux.

### Interfaces locales

| Outil | Adresse par défaut | Utilisation |
| --- | --- | --- |
| API BAN | `http://localhost:3000` | Entrées BAL et demandes d’export |
| RabbitMQ Management | `http://localhost:15672` | Exchanges, queues et messages ; `guest` / `guest` en développement |
| Mongo Express | `http://localhost:8081` | Inspection MongoDB ; authentification définie par Compose |
| pgAdmin | `http://localhost:8082` | Port et identifiants configurés par `PGADMIN_*` |
| RustFS Console | `http://localhost:9002` | Inspection du stockage S3 local |
| PostgreSQL | `localhost:5432` | Port et accès définis par `PG_*` et `PG_URL` |

Les ports indiqués correspondent aux valeurs usuelles du modèle ; consultez
[`docker-compose.dev.ban.yml`](./docker-compose.dev.ban.yml) pour les ports fixes
et ceux réellement configurables.

## Configuration de Biome

Après l’installation des dépendances, ouvrez **la racine du dépôt** dans votre
éditeur : elle contient `package.json`, `biome.json` et `.vscode/`.
Dans un terminal intégré ouvert à cette racine, vérifiez la version du projet :

```sh
# Vérification de la version locale de Biome
pnpm exec biome --version
```

Le résultat attendu est `2.6.7`. L’extension de l’éditeur utilise le Biome du
projet ; aucune installation globale n’est nécessaire. Les règles communes
proviennent de [`biome.json`](./biome.json).

<details>
<summary>VS Code — installation et formatage à la sauvegarde</summary>

1. Dans **File → Open Folder…**, ouvrez la racine du dépôt.
2. Dans **View → Extensions**, cherchez `biomejs.biome` et installez
   l’[extension officielle Biome](https://marketplace.visualstudio.com/items?itemName=biomejs.biome).
   Vous pouvez aussi accepter la recommandation du projet. Si l’extension est
   déjà installée, vérifiez qu’elle est activée pour cet espace de travail.
3. Dans la palette de commandes (`Ctrl+Shift+P`, ou `Cmd+Shift+P` sur macOS),
   lancez **Preferences: Open Workspace Settings (JSON)**. Le fichier
   [`.vscode/settings.json`](./.vscode/settings.json) fourni active déjà, pour
   JavaScript, JSX, TypeScript, TSX, JSON et JSONC :

   - `editor.defaultFormatter: "biomejs.biome"` : sélection de Biome ;
   - `editor.formatOnSave: true` : **formatage lors de la sauvegarde** ;
   - `source.fixAll.biome: "explicit"` et
     `source.organizeImports.biome: "explicit"`, dans `editor.codeActionsOnSave` :
     corrections sûres et tri des imports lors d’une sauvegarde explicite.

   Si vous aviez désactivé le formatage, remettez `editor.formatOnSave` à `true`
   dans le bloc de langages existant. Il n’y a rien à ajouter sur une installation neuve.
4. Enregistrez un fichier avec `Ctrl+S` ou `Cmd+S`, puis suivez la vérification
   proposée ci-dessous. Le réglage `"explicit"` concerne les corrections et le
   tri : une sauvegarde automatique ne déclenche pas ces deux actions.

Référence : [intégration VS Code de Biome](https://biomejs.dev/reference/vscode/).

</details>

<details>
<summary>Cursor — installation et formatage à la sauvegarde</summary>

1. Dans **File → Open Folder…**, ouvrez la racine du dépôt.
2. Dans **View → Extensions**, cherchez `biomejs.biome` et installez
   l’[extension officielle Biome sur Open VSX](https://open-vsx.org/extension/biomejs/biome).
   Vérifiez qu’elle est activée pour cet espace de travail.
3. Dans la palette de commandes (`Ctrl+Shift+P`, ou `Cmd+Shift+P` sur macOS),
   lancez **Preferences: Open Workspace Settings (JSON)**. Cursor reprend les
   réglages du projet dans [`.vscode/settings.json`](./.vscode/settings.json) :
   Biome est le formateur par défaut et `editor.formatOnSave: true` active le
   **formatage lors de la sauvegarde** pour les langages configurés. Si cette
   option a été désactivée, remettez-la à `true` dans le bloc de langages existant.
4. Enregistrez avec `Ctrl+S` ou `Cmd+S`, puis suivez la vérification ci-dessous.
   Les corrections sûres et le tri des imports sont également activés avec
   `"explicit"` : ils nécessitent cette sauvegarde explicite, même si Auto Save
   est activé.

Référence : [éditeurs compatibles avec l’extension Biome](https://biomejs.dev/configuration/editors/#vs-code).

</details>

<details>
<summary>IntelliJ IDEA — installation et formatage à la sauvegarde</summary>

1. Ouvrez la racine du dépôt avec **File → Open…**.
2. Dans **Settings / Preferences → Plugins → Marketplace**, installez le
   [plugin officiel Biome](https://plugins.jetbrains.com/plugin/22761-biome),
   puis redémarrez l’IDE si demandé.
3. Dans les réglages, cherchez **Biome**. Conservez la détection automatique
   de la configuration et du Biome local. Si la détection du programme échoue,
   renseignez **Biome CLI Path** en sélectionnant le programme local dans
   `node_modules/.bin/` à la racine du dépôt (`biome` sous macOS/Linux).
4. Activez **Enable LSP-based code formatting**, puis **Run format on save**
   pour le **formatage à la sauvegarde**. Pour retrouver aussi les actions du
   projet VS Code, activez **Run safe fixes on save** et **Sort import on save**.
   Ces options existent également dans **Tools → Actions on Save** sous les
   noms **Run Biome format**, **Run Biome apply safe fixes** et **Run Biome sort import**.
   Sur les versions du plugin qui ne proposent pas ces options, activez
   **Tools → Actions on Save → Reformat code** pour JavaScript/TypeScript et
   JSON, après avoir activé le formatage LSP de Biome.
5. Enregistrez un fichier avec `Ctrl+S` ou `Cmd+S`, puis suivez la vérification
   ci-dessous. Le dossier `.vscode/` ne configure pas IntelliJ : ces options
   doivent être activées dans l’IDE.

Références : [réglages du plugin](https://github.com/biomejs/biome-intellij#getting-started)
et [actions à la sauvegarde](https://biomejs.dev/configuration/editors/#intellij).

</details>

<details>
<summary>Vérification du formatage et dépannage — tous les éditeurs</summary>

1. Dans l’éditeur, créez un fichier **`biome-editor-check.js` à la racine du
   dépôt**. Si ce nom existe déjà, choisissez un autre nom et adaptez la commande
   ci-dessous. Collez cet exemple volontairement mal formaté :

   ```js
   export const biomeEditorCheck={message:"Bonjour",values:[1,2,3]};
   ```

2. Enregistrez avec `Ctrl+S` ou `Cmd+S`. Le contenu doit devenir :

   ```js
   export const biomeEditorCheck = { message: 'Bonjour', values: [1, 2, 3] }
   ```

3. Dans le terminal intégré, à la racine du dépôt, lancez :

   ```sh
   # Vérification du fichier enregistré, sans modification
   pnpm exec biome check biome-editor-check.js
   ```

   Résultat attendu : aucun diagnostic et code de sortie `0`. Supprimez ensuite
   uniquement le fichier d’essai que vous venez de créer, depuis l’éditeur.

Si le fichier reste inchangé, vérifiez l’activation de l’extension, l’ouverture
de la racine du dépôt et l’installation des dépendances. Dans VS Code/Cursor,
lancez **Format Document With… → Biome** sur le fichier d’essai pour distinguer
un problème de formateur d’un réglage de sauvegarde ; consultez aussi
**View → Output → Biome**. Désactivez pour cet espace de travail les actions de
formatage concurrentes de Prettier/ESLint si elles réécrivent le même fichier.

Les fichiers Markdown, les données, les fichiers générés et `working/` sont
exclus de Biome : un essai dans ces emplacements ne permet pas de vérifier
l’intégration. Le formatage à la sauvegarde peut modifier tout le fichier
ouvert ; relisez le diff et évitez un formatage global pendant la migration.
Les conventions et les commandes de qualité sont détaillées dans
[`CONTRIBUTING.md`](./CONTRIBUTING.md).

</details>

## Architecture du monorepo

`apps/` contient les applications exécutables. `packages/` contient les modules
partagés ; un package n’est pas un microservice supplémentaire.

```text
ban-platform/
├── apps/
│   ├── ban-core-api/          # API HTTP : BAL et exports
│   ├── ban-district-admin/   # Commande et worker de contexte administratif PostgreSQL
│   ├── bal-parser/            # Lecture du CSV BAL et production des lignes
│   ├── postal-code/          # API, worker BAL et référentiel postal PostgreSQL/PostGIS
│   ├── orchestrator/          # Distribution des lignes aux enrichisseurs
│   ├── beautifier/            # Normalisation des libellés et suffixes
│   ├── target-key/            # Clés de ciblage et registre PostgreSQL des codes de voie
│   ├── old-district/          # Recherche des anciennes communes via Gazetteer
│   ├── merger/                # Fusion des réponses des enrichisseurs
│   ├── ban-core-writer/       # Construction des objets BAN et écriture
│   └── ban-core-exporter/     # Génération et stockage des exports
├── packages/
│   ├── api/                   # Modèles BAN et fonctions d’accès/écriture
│   ├── config/                # Configuration partagée
│   ├── prisma-client/         # Client généré, accès PostgreSQL et migrations
│   ├── rabbitmq/              # Primitives et conventions de messagerie
│   ├── shared-lib/            # Contrats et fonctions partagés
│   └── tools/                 # Utilitaires communs
├── scripts/                   # Lancement, initialisation et outils
├── documentation/             # Procédures transverses
├── .github/workflows/         # Construction et contrôles CI
├── ban_schema.sql             # Schéma BAN de référence pour l’initialisation
├── biome.json                 # Conventions de lint, formatage et imports
├── docker-compose.dev.ban.yml  # Infrastructure du développement depuis les sources
├── docker-compose.infra.yml   # Infrastructure du lanceur d’artefacts
└── pnpm-workspace.yaml        # Applications et packages du workspace
```

Les configurations et contrats propres à chaque application restent documentés
auprès de son code ; les points d’entrée sont regroupés en fin de ce document.

## Clés de ciblage

`target-key` enrichit les messages `bal.enrich` et publie
`bal.enriched.target-key`. Il conserve une clé BAL permanente conforme lorsqu’elle
est fournie ; sinon, son calcul s’appuie sur un registre PostgreSQL de codes de voie.
Les clés de ciblage ne remplacent pas les UUID BAN.

Le schéma `target_key` est créé par la migration `0014_target_key_registry`.
Fournissez explicitement `PG_URL` et les paramètres RabbitMQ : le service ne
charge pas de `.env` lorsqu’il est lancé seul. L’initialisation des communes du
registre est une préparation distincte ; elle n’est jamais déduite automatiquement
d’un fichier BAL. Une clé fournie prioritaire ne nécessite pas d’allocation.

Les erreurs techniques disposent de trois reprises différées de 30 secondes ;
les ambiguïtés et entrées invalides sont mises en quarantaine. **L’activation
en production reste conditionnée au suivi durable des enrichissements requis**. Le merger
attend les enrichissements requis et ne publie plus après une simple attente.

Voir le [guide de target-key](apps/target-key/README.md) pour les prérequis,
les limites de résolution et la conservation des codes ; la
[procédure de vérification](apps/target-key/TESTING.md) décrit les tests isolés.

## Service postal

`postal-code` est un service HTTP indépendant qui consulte un référentiel
postal PostgreSQL/PostGIS. Son worker explicite consomme les messages BAL et
transmet codes et libellés au merger puis au writer ; voir [l’enrichissement BAL](apps/postal-code/ENRICHMENT.md).

La migration `0012_postal_reference` crée les tables du schéma `postal`.
L’alimentation des références est une opération explicite à partir de fichiers
locaux CSV/GeoJSON ; le démarrage ne télécharge et n’importe aucune donnée.
Sans référentiel chargé, la consultation répond `503`.

La configuration requiert `PG_URL` et `POSTAL_CODE_ADMIN_TOKEN`. Le service ne
charge pas de `.env` lorsqu’il est lancé seul : fournissez son environnement.
Par défaut, il écoute sur `127.0.0.1` avec un port libre affiché au démarrage.
Les routes d’administration nécessitent une activation et des droits SQL explicites.

Voir le [guide du service](apps/postal-code/README.md), les
[formats et la procédure d’import](apps/postal-code/IMPORT.md) et le
[contrat HTTP](apps/postal-code/openapi.yaml) pour préparer et utiliser les références.

## Contexte administratif

`ban-district-admin` fournit une commande de consultation/actualisation et un worker
RabbitMQ pour le contexte administratif d’une commune existante. Le worker
`dist/worker.js` lit le stockage dédié et transmet le contexte aux lignes BAL ;
les actualisations rejoignent la projection source Mongo du writer par une outbox
transactionnelle et une notification complète à révision monotone.

Le contexte est conservé dans `district_admin.context`, lié au district BAN.
La commande ne modifie ni les objets BAN, ni leur historique, ni les exports
FULL/DIFF. Les références administratives sont versionnées et leur provenance
est enregistrée avec le contexte.

Les migrations `0013_district_administrative_context` et `0016_admin_context_delivery`,
ainsi que des droits PostgreSQL adaptés, sont requises. Fournissez explicitement `PG_URL` : la commande ne charge
pas le `.env` local. `refresh` simule par défaut ; seul `--apply` écrit.
`read` consulte le contexte enregistré sans téléchargement de référence.

Le [guide du service](apps/ban-district-admin/README.md) décrit la préparation,
les droits, les contrats et la [recette fictive](apps/ban-district-admin/docs/context-review.md).
La publication cohérente des documents lookup à partir de cette projection relève de 19.1.

## Parcours d’un fichier BAL

### Services et échanges RabbitMQ

Les services du pipeline échangent leurs messages via l’exchange **`ban.pipeline`**.
Chaque consommateur possède sa queue ; le schéma montre les échanges et les
dépendances de données. Le tableau suivant donne l’ordre du traitement.

```mermaid
flowchart LR
    CLIENT["Client : fichier BAL"] -->|"POST /bal/file ou /bal/text"| API["ban-core-api"]

    subgraph BROKER["RabbitMQ"]
        PIPELINE["Exchange ban.pipeline"]
    end

    API -->|"bal.uploaded"| PIPELINE
    PIPELINE -->|"bal.uploaded · ban.parser"| PARSER["bal-parser"]
    PARSER -->|"bal.parsed"| PIPELINE
    PIPELINE -->|"bal.parsed · ban.orchestrator"| ORCH["orchestrator"]
    ORCH -->|"bal.enrich"| PIPELINE

    PIPELINE -->|"bal.enrich · 3 queues distinctes"| ENRICH["beautifier<br/>target-key<br/>old-district"]
    ENRICH -->|"bal.enriched.*"| PIPELINE
    SQLITE[("Gazetteer : SQLite")] -. "Lecture par old-district" .-> ENRICH
    ENRICH <-->|"target-key : accès aux codes de voie"| REGISTRY[("PostgreSQL : registre target_key")]

    PIPELINE -->|"bal.enriched.* · ban.merger"| MERGER["merger"]
    MERGER -->|"bal.ready"| PIPELINE
    PIPELINE -->|"bal.ready · ban.writer"| WRITER["ban-core-writer"]
    WRITER -->|"Si les identifiants requis sont présents"| PG[("PostgreSQL : BAN et historique")]
    WRITER -->|"Puis écriture documentaire"| MONGO[("MongoDB : objets BAN")]
```

Une flèche pleine représente un transfert HTTP, un message ou une écriture,
selon son libellé. La flèche pointillée représente une dépendance de lecture.
Le regroupement des trois enrichisseurs sert à garder le schéma lisible :
ils sont des processus indépendants, avec les queues `ban.beautifier`,
`ban.target-key` et `ban.old-district`.

### Du dépôt du fichier aux bases de données

| Étape | Service | Transformation et résultat |
| --- | --- | --- |
| 1. Réception | `ban-core-api` | Reçoit un fichier multipart sur `/bal/file` ou du CSV texte sur `/bal/text`, attribue un identifiant de traitement et publie `bal.uploaded`. La réponse `202` indique la mise en file, pas une écriture achevée. |
| 2. Lecture | `bal-parser` | Lit les colonnes CSV, conserve un index de ligne et publie `{ id, rows }` sur `bal.parsed`. |
| 3. Distribution | `orchestrator` | Ajoute les métadonnées d’orchestration et publie `bal.enrich`. Chaque enrichisseur reçoit le lot via sa propre queue. |
| 4. Enrichissements parallèles | `beautifier`, `target-key`, `old-district` | Produisent respectivement les libellés/suffixes, les clés et les informations d’ancienne commune. Chacun publie son résultat sur `bal.enriched.<service>`. |
| 5. Fusion | `merger` | Rassemble les réponses par identifiant de traitement et index de ligne, puis publie `bal.ready`. |
| 6. Construction | `ban-core-writer` | Transforme les lignes en communes, toponymes et adresses BAN ; vérifie les identifiants nécessaires à PostgreSQL. |
| 7. Écriture | `ban-core-writer` | Si ces identifiants sont présents, écrit dans PostgreSQL, puis dans MongoDB. S’ils manquent, saute PostgreSQL et tente l’écriture MongoDB. |

Les routes internes `/upload-bal` et `/send-bal` analysent déjà le CSV dans l’API
et publient directement `bal.parsed` : elles contournent l’étape `bal-parser`.
Elles ne doivent pas être confondues avec le parcours `/bal/file` et `/bal/text`.

### Limites actuelles à connaître

- Le merger conserve ses lots en mémoire. Après la première réponse reçue,
  il attend au plus **5 secondes** les autres enrichisseurs avant de publier
  un résultat partiel. Un service arrêté ou retardé peut donc laisser manquer
  un enrichissement.
- PostgreSQL et MongoDB sont écrits successivement, sans transaction commune.
  Une erreur peut survenir entre les deux écritures ; le schéma ne garantit
  pas leur synchronisation atomique.
- Le pipeline BAL ne fournit pas un suivi de complétude par commune
  avec une relance globale garantie. Les reprises et quarantaines doivent être
  décrites service par service ; elles ne sont pas uniformes dans tout le pipeline.

Les noms exacts, les bindings et les configurations locales sont détaillés dans
[RABBITMQ.md](./RABBITMQ.md). Les contrats HTTP sont dans
[l’OpenAPI de ban-core-api](apps/ban-core-api/openapi.yaml).

## Exports asynchrones

Les exports lisent **PostgreSQL** et suivent un flux séparé de l’import BAL.

- **FULL** : photographie des objets actifs à l’instant `at`.
- **DIFF** : changements consolidés entre `from` inclus et `to` exclu,
  pour actualiser un état de départ compatible.

```mermaid
flowchart LR
    CLIENT["Client HTTP"] -->|"Demande FULL ou DIFF"| API["ban-core-api"]
    API -->|"Création du job pending"| JOBS[("PostgreSQL : ban.job_status")]
    API -->|"export.requested"| COMMANDS["RabbitMQ : ban.commands"]
    COMMANDS -->|"Queue ban.exporter"| EXPORTER["ban-core-exporter"]
    DATA[("PostgreSQL : objets et historique BAN")] -. "Lecture" .-> EXPORTER
    EXPORTER -->|"Fichier NDJSON"| STORAGE["Local, S3 ou les deux<br/>RustFS en développement"]
    EXPORTER -->|"Statut et localisation du fichier"| JOBS
    EXPORTER -->|"export.completed ou export.failed"| EVENTS["RabbitMQ : ban.events"]
    CLIENT -->|"GET du rapport avec le token"| API
    JOBS -. "Lecture du statut" .-> API
```

L’API répond `202 Accepted` avec un token. Le suivi HTTP lit le statut enregistré
en PostgreSQL ; il n’attend pas une notification RabbitMQ pour répondre au client.
Les états sont `pending`, `processing`, `success` et `error`.

<details>
<summary>Exemple : demander un export et suivre son résultat</summary>

Dans un **nouveau terminal à la racine**, avec l’API, le broker, PostgreSQL et
l’exporter démarrés sur une base préparée :

```sh
# Adresse de l’API locale
API_BASE_URL=http://localhost:3000
# Demande d’un FULL sur le département 33
curl "${API_BASE_URL}/api/data/full/33"
# Demande d’un DIFF à partir d’une date explicite
curl "${API_BASE_URL}/api/data/diff/33?from=2026-01-01T00:00:00.000Z"
```

Chaque réponse contient son propre `response.token`. Remplacez `TOKEN_A_REMPLACER`
par celui de la demande à suivre, dans le même terminal :

```sh
# Consultation du rapport d’export
TOKEN=TOKEN_A_REMPLACER
curl "${API_BASE_URL}/api/reports/exports/${TOKEN}"
```

Attendez `success` pour une génération terminée. Le champ `report.output` indique
la sortie locale et/ou le bucket et la clé S3 selon `EXPORT_STORAGE`.
L’acceptation initiale de la demande ne prouve pas que le fichier a été produit.

</details>

`EXPORT_STORAGE` accepte `local`, `s3` et `both`. Pour S3 local, Compose démarre
RustFS et crée le bucket configuré, `ban-exports` par défaut. Les paramètres et
exemples complets sont dans le [guide de l’exporter](apps/ban-core-exporter/README.md)
et le [contrat HTTP](apps/ban-core-api/openapi.yaml).
Le contrat NDJSON BAN v0.4 et ses outils sont dans
[les spécifications d’export](apps/ban-core-exporter/specifications/ban-diff/v0.4/README.md).

## Base PostgreSQL et migrations

Prisma exécute des migrations SQL qui peuvent créer des fonctions, triggers,
extensions et index. Son modèle `schema.prisma` ne représente toutefois pas
tous les objets nécessaires à une installation complète de BAN.

Le parcours d’initialisation locale charge le schéma BAN puis reconnaît la
baseline `0000_baseline` avant d’appliquer les migrations restantes.
**Reconnaître une migration ne l’exécute pas.** Une base restaurée exige une
comparaison de structure avant cette reconnaissance.

| Besoin | Documentation de référence |
| --- | --- |
| Choisir entre base vide, restaurée et déjà suivie | [Guide Prisma et migrations](packages/prisma-client/migration.md) |
| Sauvegarder, restaurer ou mettre à niveau PostgreSQL | [Procédures PostgreSQL](documentation/postgresql/README.md) |
| Vérifier une restauration avant utilisation | [Audit après restauration](documentation/postgresql/mise-a-niveau-apres-restauration.md) |
| Tester sur une base jetable | [Tests PostgreSQL](packages/prisma-client/tests/README.md) |

Avant toute écriture, vérifiez le serveur, la base et le rôle réellement désignés
par `PG_URL`. Conservez les anciennes migrations et leurs empreintes ; une
évolution du schéma doit passer par une nouvelle migration.

## Tests et qualité

Dans un terminal à la racine, après installation des dépendances et préparation
des packages requis :

```sh
# Construction de toutes les applications et de leurs dépendances
pnpm build
# Exécution des suites test disponibles dans le workspace
pnpm test
# Vérification des conventions Biome du projet
pnpm test:quality
# Vérification de l’assistant .env et de son chargement, sur des fichiers fictifs
pnpm test:env
```

`pnpm test` ignore les packages sans script `test`. Il ne lance pas les suites
PostgreSQL opt-in, les benchmarks ni les migrations. Sa réussite ne signifie
pas que tous les services ou tous les parcours entre services ont été testés.

Pour cibler un composant ou le contrôle d’un fichier modifié :

```sh
# Exécution des tests de l’exporter
pnpm --filter @ban/ban-core-exporter test
# Contrôle ciblé, sans correction automatique
pnpm check .vscode/settings.json
```

Adaptez le chemin au fichier que vous modifiez. Le contrôle global peut encore
signaler la dette des fichiers hérités. Les commandes de correction, le contrôle des changements de PR et la
migration progressive sont détaillés dans [CONTRIBUTING.md](./CONTRIBUTING.md).

Le script historique `pnpm --filter @ban/ban-core-writer test:prisma` vérifie
une connexion à PostgreSQL avec le `.env` racine ; ce n’est pas une suite de
validation du schéma ou des migrations. Les véritables intégrations doivent
être lancées avec leurs prérequis et leurs ressources de test dédiées.

### Vérifications GitHub des pull requests

Le [workflow de tests et de qualité](.github/workflows/code-quality.yml) lance
trois contrôles indépendants sur chaque pull request :

| Contrôle | Vérifications |
| --- | --- |
| Biome | Tests des conventions, puis lint, formatage et tri des imports des fichiers modifiés par rapport à la branche cible réelle. |
| Tests des scripts | Suites Node ordinaires découvertes dans `scripts/`, dont l’assistant `.env` et les outils à données fictives. Les tests de conventions sont traités par le contrôle Biome. |
| Tests du workspace | Installation figée, génération Prisma, compilation, puis `pnpm test` pour les applications et packages qui proposent une suite. |

Les erreurs font échouer le contrôle correspondant ; aucun échec n’est masqué.
Une nouvelle mise à jour de la PR annule l’exécution devenue obsolète.
Le job du workspace utilise des paramètres de connexion fictifs, sans `.env`
personnel ni secrets de déploiement. Il ne démarre pas de service de données.

Les intégrations PostgreSQL/S3, les scripts `test:prisma` et les benchmarks
restent explicitement séparés. Les tests des applications nouvelles entrent
automatiquement dans le contrôle dès qu’elles déclarent un script `test`.
Les exceptions de Biome et le périmètre progressif restent ceux de
[CONTRIBUTING.md](./CONTRIBUTING.md).

## Exécution des artefacts CI

Ce mode télécharge les archives produites par un run GitHub Actions et les
exécute en Docker ou sous forme de processus Node locaux. Il est distinct du
développement depuis les sources ; son infrastructure est définie dans
`docker-compose.infra.yml`.

<details>
<summary>Prérequis, lancement et conservation des données</summary>

Prérequis supplémentaires : GitHub CLI `gh` authentifié avec accès aux artefacts,
`fzf`, `tar`, Docker démarré et Node.js. Dans un terminal à la racine :

```sh
# Sélection du mode et du run CI, puis téléchargement et lancement
pnpm ban:start
```

Le lanceur demande un mode et un run, puis extrait les services dans `.services/`.
Il utilise `.env.docker` en mode Docker et `.env` en mode local ; ces fichiers
doivent désigner l’infrastructure choisie. Ils ne sont pas interchangeables avec
la configuration des conteneurs de développement.

`.artifacts/` et `.services/` sont recréés à chaque lancement. N’y conservez pas
de données à préserver. Le référentiel Gazetteer doit être rendu disponible
à l’emplacement attendu par le service extrait : `/app/data/gazetteer.sqlite`
en conteneur, ou `data/gazetteer.sqlite` dans son dossier en exécution locale.
La copie placée dans les sources du monorepo n’est pas automatiquement partagée
avec les services extraits. Pour un conteneur, prévoyez un montage persistant
du dossier de données ; une archive du service ne contient pas ce référentiel.

Ce lanceur agit sur son infrastructure et ses conteneurs. Utilisez un
environnement dédié ; ne superposez pas ses services aux services de développement
qui occupent déjà les mêmes ports. La réussite du téléchargement ne garantit
ni l’initialisation des bases ni la bonne santé de toutes les applications.

</details>

## Documentation complémentaire

| Sujet | Point d’entrée |
| --- | --- |
| Conventions et contrôles de qualité | [CONTRIBUTING.md](./CONTRIBUTING.md) |
| Exchanges, queues et routing keys | [RABBITMQ.md](./RABBITMQ.md) |
| Contrats HTTP | [OpenAPI de ban-core-api](apps/ban-core-api/openapi.yaml) |
| Exports BAN FULL/DIFF et stockage | [Guide de l’exporter](apps/ban-core-exporter/README.md) |
| Contrat NDJSON et validation | [Spécifications BAN v0.4](apps/ban-core-exporter/specifications/ban-diff/v0.4/README.md) |
| PostgreSQL : sauvegardes et mises à niveau | [Procédures PostgreSQL](documentation/postgresql/README.md) |
| Prisma : initialisation et migrations | [Guide Prisma](packages/prisma-client/migration.md) |
| Clés de ciblage et registre des voies | [Guide de target-key](apps/target-key/README.md) · [Vérifications](apps/target-key/TESTING.md) |
| Service postal et alimentation des références | [Guide postal](apps/postal-code/README.md) · [Import](apps/postal-code/IMPORT.md) |
| Contexte administratif des communes | [Guide de ban-district-admin](apps/ban-district-admin/README.md) |
