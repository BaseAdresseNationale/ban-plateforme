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
- [Service postal](#service-postal)
- [Contexte administratif](#contexte-administratif)
- [Clés de ciblage](#clés-de-ciblage)
- [Parcours d’un fichier BAL](#parcours-dun-fichier-bal)
- [Exports asynchrones](#exports-asynchrones)
- [Base PostgreSQL et migrations](#base-postgresql-et-migrations)
- [Tests et qualité](#tests-et-qualité)
- [Exécution des artefacts CI](#exécution-des-artefacts-ci)
- [Documentation complémentaire](#documentation-complémentaire)

## Démarrer en local

### 1. Préparer les outils et récupérer le projet

Prérequis : **Node.js 26 LTS**, **pnpm 12** selon le manifeste,
Docker avec Compose et un terminal Bash pour les scripts de lancement.
Les versions exactes de référence sont inscrites dans `.nvmrc` pour Node.js
et dans le champ `packageManager` du `package.json` racine pour pnpm. La CI et les
images Node.js générées utilisent ces références.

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
```

Si vous utilisez nvm, chargez la référence Node.js dans ce terminal :

```sh
# Installation de la référence si nécessaire
nvm install
# Sélection de la référence pour ce terminal
nvm use
```

Avec un autre gestionnaire, sélectionnez la version indiquée dans `.nvmrc`.
Installez ensuite les dépendances :

```sh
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

À la création, choisissez **Configurer les variables** pour ouvrir le questionnaire
ou **Utiliser les valeurs par défaut** pour préparer le fichier depuis `.env.example`.

Si le fichier contient déjà une partie des variables attendues, **Guidé - Complet**
ouvre tous les champs, **Guidé - Partiel** demande uniquement les valeurs manquantes
et **Compléter les variables manquantes avec les valeurs par défaut** les prépare
directement. Si aucune variable attendue n’est encore présente, le menu propose
le parcours complet et le remplissage automatique. Si toutes sont présentes,
choisissez **Mettre à jour les valeurs** pour ouvrir le questionnaire prérempli.
**Conserver les valeurs déjà renseignées** est présélectionné. Ce choix passe
directement aux options de nettoyage pertinentes, puis termine la commande.

Une confirmation précède l’écriture.
`[Ctrl+C]` ou un refus de confirmation annule la préparation.

Les sauvegardes de l’assistant utilisent un verrou exclusif `.env.setup.lock`
pendant la vérification finale et le remplacement du fichier. Si une sauvegarde
est déjà en cours, la commande refuse l’écriture et demande de relancer. Après
une interruption brutale, vérifiez qu’aucune instance n’écrit encore avant de
retirer un verrou résiduel. Un changement du fichier pendant le questionnaire
provoque également un refus. Si l’écriture a réussi mais que le nettoyage échoue,
l’assistant confirme l’enregistrement et signale séparément le fichier résiduel.

En mode guidé, les champs sont préremplis avec les valeurs actuelles de `.env`,
même si le fichier est déjà complet. Modifiez le texte, ou appuyez sur `[Entrée]`
pour conserver la valeur affichée. Les listes reprennent également le choix actuel.
Pour un champ absent de `.env`, `[Entrée]` adopte la valeur par défaut.
**[Ctrl+R]** restaure la valeur par défaut du champ actuel depuis `.env.example`
et passe au suivant. Le raccourci fonctionne aussi pour les secrets et les listes.
Utilisez les `[Flèches]` pour naviguer dans les listes, puis `[Entrée]` pour valider.
Les choix déclarés dans le modèle, comme le stockage des exports, sont proposés
sous forme de liste. À la confirmation d’enregistrement, **Oui** est présélectionné
et `[Entrée]` valide l’écriture. Les secrets restent masqués et `[Entrée]`
conserve leur valeur proposée. Les couleurs suivent les capacités du terminal
et peuvent être désactivées avec `NO_COLOR=1`.
L’assistant demande un terminal compatible ANSI, comme celui de VS Code ;
les terminaux déclarés `TERM=dumb` sont refusés.

Les nouvelles valeurs simples sont écrites sans guillemets (`PG_HOST=localhost`).
Des guillemets sont ajoutés uniquement pour conserver fidèlement les caractères
spéciaux, les retours à la ligne ou les espaces en début et fin de valeur.

Lors de l’enregistrement interactif, les déclarations connues suivent l’ordre et les sections
de `.env.example`. L’assistant regroupe les sections portant le même titre.
Les variables supplémentaires conservées sont regroupées dans la section finale
`# === Variable(s) supplémentaire(s) ===`, dans leur ordre d’apparition.
Les sections sans déclaration active sont omises.
Le fichier enregistré commence sans ligne vide, sépare les sections par une
ligne vide et se termine par un seul saut de ligne.
Après la confirmation d’enregistrement, il demande si vous souhaitez conserver
les commentaires. **Non** est présélectionné pour un nouveau fichier et **Oui**
pour un fichier existant. Si le fichier existe déjà et ne contient aucun
commentaire à retirer, l’assistant passe directement à l’écriture. Les titres
de section sont conservés dans les deux cas.
Si les valeurs sont inchangées mais que le fichier contient des commentaires à
retirer, l’assistant propose ce nettoyage directement. **Non** est présélectionné.
Cinq points sur la ligne de saisie indiquent qu’un secret
est disponible. `[Entrée]` conserve sa valeur, une nouvelle saisie la remplace et
`[Ctrl+R]` restaure sa valeur par défaut.
Les champs multilignes demandent deux appuis sur `[Entrée]` pour valider.
Dans le parcours des variables manquantes, les valeurs existantes restent intactes
et les valeurs présentes mais vides ne sont complétées qu’avec votre accord.
Les variables commentées dans `.env.example` ne sont pas
proposées. L’assistant détecte les déclarations ajoutées ou décommentées dans
`.env.example` au prochain lancement. Si une variable manque dans `.env`,
le parcours guidé la propose et le parcours automatique prend sa valeur par défaut.

En fin de parcours, **Variables supplémentaires** liste, dans leur ordre
d’apparition, les noms de variables de `.env` absentes des déclarations actives de
`.env.example`. Toutes les cases sont cochées pour les conserver. Utilisez `[Espace]`
pour décocher celles à supprimer, puis confirmez l’enregistrement.

Pour préciser un type, une liste de choix ou une valeur obligatoire, ajoutez une
annotation JSON `# @env` juste avant la déclaration concernée dans `.env.example` :

```dotenv
# @env {"type":"integer","min":1,"max":65535,"required":true}
PG_PORT=5432
# @env {"type":"select","options":["s3","local","both"],"required":true}
EXPORT_STORAGE=s3
# @env {"type":"boolean","required":true}
EXPORT_S3_FORCE_PATH_STYLE=true
# @env {"required":true}
LOCAL_LABEL=
# @env {"required":false}
OPTIONAL_LABEL=
```

`required: true` impose une valeur non vide, y compris si le modèle n'en fournit
pas. Une valeur constituée uniquement d'espaces est alors refusée. Sans cette
annotation, ou avec `required: false`, une valeur vide est autorisée : sa présence
dans le modèle ne la rend pas obligatoire. `type` est facultatif dans l'annotation.
Le questionnaire redemande une valeur obligatoire laissée vide ; un parcours sans
saisie échoue avant l'enregistrement si aucune valeur n'est disponible.
Cette annotation concerne l'assistant ; les services conservent leurs propres
contrôles de configuration au démarrage.

Les types disponibles sont `text`, `password`, `number`, `integer`, `boolean`
et `select`. `min` et `max` bornent les nombres. Pour `select`, `options` contient
des chaînes, ou des objets `{ "value": "s3", "label": "S3", "hint": "Stockage objet" }`
pour personnaliser les libellés. Les booléens proposent Oui/Non et sont enregistrés
comme `true`/`false`. Les annotations sont vérifiées avant le questionnaire ; les
valeurs non vides nouvellement préparées doivent respecter le type, y compris
dans le parcours des variables manquantes. En mode guidé, les valeurs doivent respecter
le type déclaré pour être validées, sauf si elles restent vides et facultatives.
Sans annotation, la saisie est textuelle ; les noms de secrets et de ports gardent
leur masquage et leur validation automatiques. Une annotation `password` permet
de masquer une variable dont le nom n’est pas reconnu comme confidentiel.

L’assistant calcule `PG_URI`, `PG_URL`, `MONGO_URI` et `RABBIT_URL` à partir
des paramètres de connexion. Il actualise les URI qui correspondent aux anciens
paramètres lorsqu’un champ de connexion change. Il conserve les URI personnalisées
et signale leur nom si les paramètres associés ont changé.
Si les anciens paramètres sont invalides et empêchent cette comparaison,
l’assistant conserve les URI déjà renseignées comme des URI personnalisées à
vérifier. Leur présence ne bloque pas l’enregistrement des paramètres corrigés ;
les contrôles restent appliqués aux nouvelles URI calculées.
Dans un parcours guidé, une URI ciblée mais vide est recalculée comme une URI
absente. Les hôtes contenant des séparateurs d’URI sont refusés ; les noms DNS
et les adresses IPv6 restent acceptés. Les noms de bases PostgreSQL doivent être
restitués à l’identique par le client utilisé par le projet ; sinon l’assistant
demande de corriger le nom avant toute écriture.
Lors d’une modification guidée des paramètres RustFS, l’endpoint et les
identifiants S3 qui suivaient les anciennes valeurs calculées proposent les
nouvelles valeurs. Les valeurs S3 personnalisées restent proposées telles quelles.
L’assistant ne démarre aucun service, ne teste aucune connexion et ne télécharge
aucun référentiel.

L’assistant cible le `.env` à la racine du projet. Par défaut, il requiert un
terminal interactif. Pour le lancer sans question ou consulter son aide :

```sh
pnpm env:setup --non-interactive

# Aide et version du script
pnpm env:setup --help
pnpm env:setup --version
```

Les formes courtes sont `-h` pour l’aide et `-v` pour la version.

Avec `--non-interactive` (ou `-ni`), l’assistant conserve les valeurs déjà présentes,
y compris les valeurs facultatives volontairement vides, et la disposition du
fichier existant, commentaires et titres de sections sans variable compris.
Il remplit uniquement les champs obligatoires vides avec les valeurs par défaut
de `.env.example` et ajoute les déclarations absentes en fin de fichier, avec leurs
titres de section. Les déclarations commentées du modèle restent inactives.
Les valeurs facultatives vides sont conservées même si le modèle propose une
valeur non vide ; une URI facultative explicitement vide n'est pas recalculée.
Si une variable obligatoire reste sans valeur ou si une valeur par défaut non vide
est invalide, la commande termine avec un code non nul avant d’écrire le fichier.

Une configuration manuelle reste possible : si `.env` n’existe pas, copiez
`.env.example` vers `.env`, puis adaptez les valeurs. Le modèle reste la
référence des variables disponibles ; les déclarations commentées restent inactives.

Comparez votre configuration avec
[`.env.example`](./.env.example). Ajustez notamment :

| Ensemble | Variables à vérifier |
| --- | --- |
| PostgreSQL | `PG_HOST`, `PG_PORT`, `PG_DB`, `PG_USER`, `PG_PASSWORD`, `PG_URL` et `PG_URI` |
| MongoDB | `MONGO_HOST`, `MONGO_PORT`, `MONGO_DB` et `MONGO_URI` |
| RabbitMQ | `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` et `RABBIT_URL` |
| Stockage des exports | `EXPORT_STORAGE`, `EXPORT_S3_*`, `RUSTFS_*` si stockage S3 local |

Si vous modifiez le fichier à la main, vérifiez aussi les URI correspondantes.
Par exemple, une modification de `PG_USER` ou de `PG_DB` peut nécessiter un
ajustement de `PG_URL` et `PG_URI`.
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

Avant toute commande Docker, l’initialisation refuse un conflit entre les valeurs
exportées dans le terminal et celles de `.env` pour `PG_CONTAINER_NAME`, `PG_HOST`,
`PG_PORT`, `PG_DB`, `PG_USER`, `PG_PASSWORD`, `PG_URI` ou `PG_URL`. Le diagnostic
nomme les variables concernées sans afficher leurs valeurs. Retirez les exports
contradictoires ou corrigez intentionnellement `.env` après vérification de la cible,
puis relancez. Des valeurs identiques sont acceptées. Pour le lancement de
développement et des artefacts, les variables déjà exportées restent prioritaires.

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

Sans ce référentiel, `old-district` ne démarre pas. Le merger conserve les
contributions reçues en attente de celle d’`old-district`. Installez le
fichier avant de démarrer les applications.

### 7. Démarrer les applications

Si votre configuration locale existe déjà, renseignez `MERGER_MONGO_URL` et
`MERGER_MONGO_DB` comme dans `.env.example`. Pour un lancement dans Docker,
utilisez le modèle `.env.docker`. Ces deux variables sont requises aussi en
production. Les instances du merger qui partagent les mêmes files RabbitMQ
doivent utiliser la même base de fusion.

```sh
# Démarrage des applications Node en mode développement avec rechargement
pnpm dev
```

Le lanceur redemande le démarrage de l’infrastructure, puis exécute les scripts
`dev` disponibles dans les applications et packages. Gardez ce terminal ouvert ;
utilisez un **nouveau terminal à la racine** pour les commandes de contrôle.

Les cinq enrichisseurs démarrent en mode `dev`. Préparez auparavant
[les références postales et les connexions](apps/postal-code/ENRICHMENT.md).
La consultation HTTP reste facultative. Pour l’activer dans un autre terminal,
suivez le [guide du serveur postal](apps/postal-code/README.md#lancer-la-consultation).

L’API utilise généralement `http://localhost:3000`. Un service doit être vérifié
par ses logs et ses points de contrôle : le lanceur ne garantit pas à lui seul
la disponibilité de tous les consommateurs ni la réussite d’un import BAL.

### Vérifier l’API

Dans un **nouveau terminal à la racine**, avec `ban-core-api` démarré :

```sh
# Vérification de la réponse HTTP du processus API
curl --fail http://localhost:3000/ping
curl --fail http://localhost:3000/health
```

Résultats attendus : `pong`, puis `{"status":"ok"}`. Ces routes vérifient la
réponse de l’API ; elles ne certifient ni la disponibilité des bases et du broker,
ni la complétude d’un traitement BAL. Adaptez le port si nécessaire.

Pour consulter les contrats HTTP, lancez dans ce terminal :

```sh
# Ouverture de l’aperçu local OpenAPI, sans démarrage des services métier
pnpm --filter @ban/ban-core-api docs:dev
```

Ouvrez l’URL affichée dans le navigateur ; arrêt de l’aperçu avec `Ctrl+C`.
Le [guide de l’API](apps/ban-core-api/README.md) décrit également la validation
et la génération de cette documentation.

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

Le résultat attendu est `2.6.11`. L’extension de l’éditeur utilise le Biome du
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
│   ├── ban-district-admin/   # Contrôle des communes et contexte administratif
│   ├── bal-parser/            # Lecture du CSV BAL et production des lignes
│   ├── postal-code/           # Consultation, import et enrichissement postal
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

## Service postal

`postal-code` propose une consultation HTTP et un processus d’enrichissement des BAL
qui écoute RabbitMQ. Les deux interrogent directement le même référentiel PostgreSQL/PostGIS.
Le [worker postal](apps/postal-code/ENRICHMENT.md) calcule la contribution postale.
Le processus postal écoute `bal.enriched.ban-district-admin` et publie `bal.enriched.postal-code`.
Le service `merger` attend les cinq contributions avant de transmettre la BAL au writer.

La migration `0012_postal_reference` crée les tables du schéma `postal`.
L’alimentation des références est une opération explicite à partir de fichiers
locaux CSV/GeoJSON ; le démarrage ne télécharge et n’importe aucune donnée.
Sans référentiel chargé, la consultation répond `503`.

Le serveur HTTP requiert un jeton `POSTAL_CODE_ADMIN_TOKEN` en plus de `PG_URL`.
Il ne charge pas de `.env` lorsqu’il est lancé seul. Fournissez son environnement.
Par défaut, il écoute sur `127.0.0.1` avec un port libre affiché au démarrage.

### Démarrage des cinq enrichisseurs avec Docker

Les cinq images démarrent leur consommateur RabbitMQ avec `node dist/index.js`.
Dans les lanceurs Docker, réservez le nom `rabbitmq` au courtier du réseau privé.
Seul le consommateur postal reçoit l’exception de transport décrite dans
[son guide](apps/postal-code/ENRICHMENT.md). Les lanceurs montent le
[Gazetteer](#6-préparer-le-gazetteer) en lecture seule. Contrôlez sa provenance,
son format et ses droits pour l’utilisateur du conteneur avant la bascule.
Avant tout arrêt, les deux lanceurs chargent l’index dans un conteneur temporaire
sans réseau, avec le même fichier et le même pilote. Ce contrôle ne parcourt pas
toutes les géométries. En développement, la génération du client Prisma et la
construction des images précèdent aussi l’arrêt de la pile.

| Application | Processus par défaut | Entrée séparée |
| --- | --- | --- |
| `ban-district-admin` | Contrôle communal et diffusion du contexte | `node dist/cli.js` pour `read` et `refresh` |
| `postal-code` | Enrichissement des BAL | `node dist/server.js` pour la consultation HTTP |
| `beautifier`, `target-key`, `old-district` | Calcul de leur contribution | — |

Les deux lanceurs publient les ports sur `127.0.0.1` uniquement. Réservez l’hôte
et le réseau Docker aux services de confiance. Les routes `POST /bal/file` et
`POST /bal/text` peuvent déclencher une écriture et ne vérifient pas elles-mêmes
les droits du déposant. Avant toute ouverture externe, placer une passerelle
authentifiée devant l’API et refuser les dépôts sans habilitation. Pour exposer
le seul Lookup, limiter cette passerelle aux routes de lecture du Lookup. Tester les deux
refus depuis l’extérieur et vérifier qu’aucun message ne parvient au parseur.
Le jeton de consultation postale ne protège pas les dépôts.

Avant la première bascule, vérifier le
[stockage du courtier](RABBITMQ.md#conservation-des-messages-avec-docker).
Un ancien stockage anonyme doit être traité avec l’exploitation avant tout arrêt.

Dans le plan de production, `postal-code-worker` fonctionne sans jeton.
L’option `--with-postal` après `plan` puis après `apply` ajoute un second conteneur
depuis la même image. Seul ce serveur reçoit `POSTAL_CODE_ADMIN_TOKEN`, fourni au
lanceur hors du fichier partagé. Les deux lanceurs refusent ce jeton dans le
fichier commun. Avec l’option HTTP, le lanceur de production valide son format
dans l’image postale avant la bascule. Les clients internes conservent
`http://postal-code:3000`. Aucun port postal n’est publié sur l’hôte.

Avant de rouvrir les entrées, contrôler dans RabbitMQ les cinq consommateurs,
puis vérifier sur une BAL de recette que le merger reçoit cinq réponses et publie
`bal.ready`. Une réponse HTTP du serveur postal ne suffit pas à vérifier la file.

Les anciennes commandes directes `node dist/worker.js` deviennent
`node dist/index.js`. Les scripts pnpm `worker` et `district` restent disponibles.
Avant tout arrêt, le lanceur de production contrôle les fichiers d’entrée des
images communale et postale. Si un tag précède cette organisation, utiliser le
lanceur correspondant à ce tag après [vidange des traitements](RABBITMQ.md#modifier-le-nombre-denrichisseurs).
Omettre `--with-postal` ne retire pas l’enrichisseur.

Hors ligne, choisir un tag fixe et vérifier les empreintes des images locales.
Ajouter `--offline` après `plan` puis après `apply`. Le lanceur refuse `latest`
et les tags finissant par `-latest`, vérifie les images en cache avant tout arrêt
et interdit le téléchargement au démarrage. Le retour arrière ne restaure aucune donnée.

Le [contrôle PostGIS](packages/prisma-client/migration.md) reste obligatoire avant
les migrations même quand le serveur HTTP est désactivé. Le plan conserve
PostgreSQL 15 avec l’image `postgis/postgis:15-3.4`. Avant la première bascule,
vérifier la cible effective de `PG_URL`, la compatibilité du volume PostgreSQL 15
et la sauvegarde. Un volume existant ne déclenche pas les scripts d’initialisation
d’une base neuve. Pour une base externe, vérifier séparément son extension.

Voir le [guide du service](apps/postal-code/README.md), les
[formats et la procédure d’import](apps/postal-code/IMPORT.md) et le
[contrat HTTP](apps/postal-code/openapi.yaml) pour préparer et utiliser les références.

## Contexte administratif

La commande de `ban-district-admin` consulte et enrichit le contexte d'une
commune existante. Le même service fournit un consommateur RabbitMQ distinct,
lancé par `pnpm dev`. Il contrôle la commune avant les quatre autres calculs.
Sans ce processus, le traitement reste en attente.

Le contexte est conservé dans `district_admin.context`, lié au district BAN.
La commande ne modifie ni les objets BAN, ni leur historique, ni les exports
FULL/DIFF. Les références administratives sont versionnées et leur provenance
est enregistrée avec le contexte.

La migration `0013_district_administrative_context` et des droits PostgreSQL
adaptés sont requis. Fournissez explicitement `PG_URL` : la commande ne charge
pas le `.env` local. `refresh` simule par défaut ; seul `--apply` écrit.
`read` consulte le contexte enregistré sans téléchargement de référence.

Le [guide de la commande](apps/ban-district-admin/README.md) décrit la préparation,
les droits, les statuts retournés et les exemples d’utilisation.

## Clés de ciblage

`target-key` enrichit les messages `bal.enriched.ban-district-admin` et publie
`bal.enriched.target-key`. Il conserve une clé BAL permanente conforme lorsqu’elle
est fournie ; sinon, son calcul s’appuie sur un registre PostgreSQL de codes de voie.
Les clés de ciblage ne remplacent pas les UUID BAN.

Le schéma `target_key` est créé par la migration `0014_target_key_registry`.
Fournissez explicitement `PG_URL` et les paramètres RabbitMQ : le service ne
charge pas de `.env` lorsqu’il est lancé seul. L’initialisation des communes du
registre est une préparation distincte ; elle n’est jamais déduite automatiquement
d’un fichier BAL. Une clé fournie prioritaire ne nécessite pas d’allocation.

Les erreurs techniques disposent de trois reprises différées de 30 secondes.
Les ambiguïtés et entrées invalides sont mises en quarantaine. Le merger attend une
contribution positive de chacun des enrichisseurs avant de préparer l'écriture.
Un message en quarantaine exige donc un traitement explicite avant un éventuel rejeu.

Voir le [guide de target-key](apps/target-key/README.md) pour les prérequis,
les limites de résolution et la conservation des codes ; la
[procédure de vérification](apps/target-key/TESTING.md) décrit les tests isolés.

## Parcours d’un fichier BAL

### Services et échanges RabbitMQ

Une **Base Adresse Locale (BAL)** est un fichier CSV qui décrit les voies et les
adresses d’une ou plusieurs communes. L’API accepte le fichier, puis les services
se transmettent le travail par **RabbitMQ**, la messagerie de la plateforme.
Une réponse HTTP `202` signifie que le dépôt est en file d’attente.

```mermaid
flowchart TD
  API["ban-core-api<br/>Recevoir le CSV"] --> P["bal-parser<br/>Lire les lignes"]
  P --> A["ban-district-admin<br/>Vérifier la commune"]
  A -->|Ban-ID inconnu ou commune inactive| Q["Quarantaine"]
  A --> B["beautifier<br/>Libellés"]
  A --> T["target-key<br/>Clés"]
  A --> O["old-district<br/>Ancienne commune"]
  A --> C["postal-code<br/>Codes postaux"]
  A -->|Réponse administrative| M["merger<br/>Réunir les 5 réponses"]
  B --> M
  T --> M
  O --> M
  C --> M
  M --> W["ban-core-writer<br/>Contrôler et enregistrer"]
  W -->|Identifiants complets| PG[("PostgreSQL<br/>Données et historique")]
  PG -->|Puis| MG[("MongoDB<br/>Publication par commune")]
  W -->|Repli autorisé| MG
  classDef entree fill:#a5b2c7,stroke:#64748b,color:#141d2e
  classDef controle fill:#70acec,stroke:#356ba6,color:#141d2e
  classDef calcul fill:#70d7b3,stroke:#287962,color:#141d2e
  classDef fusion fill:#c1a8ec,stroke:#7554ae,color:#141d2e
  classDef stockage fill:#64c886,stroke:#297a4a,color:#141d2e
  classDef alerte fill:#f59b98,stroke:#ae454c,color:#141d2e
  class API,P entree
  class A,W controle
  class B,T,O,C calcul
  class M fusion
  class PG,MG stockage
  class Q alerte
```

### Du dépôt du fichier aux bases de données

**Exemple fictif.** Le CSV indique `96002`. Le Ban-ID, l’identifiant stable de
la commune, désigne une commune active dont le code INSEE en base est `96001`.
Les quatre services en parallèle reçoivent `96001`. Le fichier reste intact.
Si le Ban-ID est inconnu, le dépôt est mis de côté pour examen (quarantaine).
Si le Ban-ID de commune est absent, les calculs utilisent le code du CSV.

| Étape | Service | Que se passe-t-il ? |
| --- | --- | --- |
| Réception | [ban-core-api](apps/ban-core-api/README.md) | Accepte un fichier sur `/bal/file` ou du texte sur `/bal/text`. Attribue un identifiant au dépôt et envoie `bal.uploaded`. |
| Lecture | [bal-parser](apps/bal-parser/README.md) | Numérote les lignes, publie `bal.parsed` et attend la confirmation de RabbitMQ avant de valider la réception du CSV. |
| Commune | [ban-district-admin](apps/ban-district-admin/README.md) | Vérifie la commune dans PostgreSQL. Sa réponse compte pour la fusion et déclenche les quatre calculs. |
| Calculs en parallèle | [beautifier](apps/beautifier/README.md), [target-key](apps/target-key/README.md), [old-district](apps/old-district/README.md), [postal-code](apps/postal-code/README.md) | Chaque service ajoute son résultat et publie `bal.enriched.<service>`. Les clés utilisent un registre PostgreSQL, les anciennes communes un fichier SQLite et les codes postaux des zones géographiques. |
| Fusion | [merger](apps/merger/README.md) | Rassemble les réponses par dépôt et par ligne. Quatre réponses sur cinq ne suffisent pas pour envoyer `bal.ready`. |
| Écriture | [ban-core-writer](apps/ban-core-writer/README.md) | Construit les communes, les voies ou lieux-dits et les adresses. Avec les identifiants requis, il écrit dans PostgreSQL puis publie dans MongoDB. |

**Si un identifiant requis manque sur une ligne**, le choix du repli concerne
tout le fichier. Le writer vérifie si une commune du dépôt a déjà intégré une BAL avec suivi
de l’historique. Si aucune ne l’a fait, il publie dans MongoDB seul, sans Ban-ID.
Sinon, il refuse le dépôt avant écriture.

Les flèches indiquent l’ordre des traitements. RabbitMQ distribue les messages
via `ban.pipeline`, avec une file par consommateur. Voir les [liaisons entre
services](RABBITMQ.md#flux-actuel) et la [modification du nombre
d’enrichisseurs](RABBITMQ.md#modifier-le-nombre-denrichisseurs).

L’API transmet le CSV brut à `bal-parser`. Les anciennes routes de démonstration
`/upload-bal` et `/send-bal` ne sont plus montées et répondent 404.

### Limites actuelles à connaître

- La taille du CSV ne suffit pas pour prévoir celle du message. Les
  [limites de target-key](apps/target-key/README.md#reprises-et-limites)
  portent sur les lignes et les octets du message après contrôle communal.
- Le merger garde les contributions reçues dans MongoDB. Un dépôt reste en
  attente si un enrichisseur est arrêté ou retardé. Le
  [README du merger](apps/merger/README.md) décrit sa configuration MongoDB
  et la reprise de la fusion après redémarrage.
- PostgreSQL et MongoDB sont écrits successivement, sans transaction commune.
  En cas de panne, le writer reprend la publication sans réécrire les données
  PostgreSQL. Si le [code INSEE change après cette écriture](apps/ban-core-writer/README.md#changement-du-référentiel-après-écriture-postgresql),
  le même dépôt conserve le code validé. Une commune inactive ou un ancien
  code réattribué demande une intervention.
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

### Configuration S3 locale et anciens noms MinIO

RustFS utilise les variables `RUSTFS_*` et le nom de service `rustfs`. Avant de
redémarrer une installation configurée avec les anciens noms, reporter les
valeurs dans la configuration suivante et conserver le volume RustFS existant :

| Ancienne configuration | Configuration RustFS |
| --- | --- |
| `MINIO_ROOT_USER` | `RUSTFS_ACCESS_KEY` |
| `MINIO_ROOT_PASSWORD` | `RUSTFS_SECRET_KEY` |
| `MINIO_API_PORT` | `RUSTFS_API_PORT` |
| `MINIO_CONSOLE_PORT` | `RUSTFS_CONSOLE_PORT` |
| `http://minio:9000` dans le réseau Compose | `http://rustfs:9000` |

Les anciens noms ne sont plus pris en charge. Sans valeurs `RUSTFS_*` explicites,
les identifiants locaux par défaut de Compose sont `rustfsadmin`. Les variables
`EXPORT_S3_*` restent les paramètres du client S3, également utilisé avec RustFS.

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
# Construction des sorties de production des applications et dépendances
pnpm build
# Vérification des types des sources et des tests, sans émission
pnpm typecheck
# Exécution des suites test disponibles dans le workspace
pnpm test
# Vérification des builds et des véritables paquets de production
pnpm test:artifacts
# Vérification des conventions Biome du projet
pnpm test:quality
# Vérification de l’assistant .env et de son chargement, sur des fichiers fictifs
pnpm test:env
```

Les builds nettoient leur propre `dist` et en excluent les tests et les outils
de développement. `pnpm typecheck` conserve la vérification des types de toutes
les sources. Les règles de packaging sont décrites dans
[les conventions de compilation](CONTRIBUTING.md#compilation-et-paquets-de-production).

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

Adaptez le chemin au fichier que vous modifiez. `pnpm lint` doit réussir sur
l’ensemble du dépôt ; `pnpm check` peut encore signaler la dette de formatage
et de tri des imports. Les commandes de correction et les contrôles séparés
sont détaillés dans [CONTRIBUTING.md](./CONTRIBUTING.md).

Le script historique `pnpm --filter @ban/ban-core-writer test:prisma` vérifie
une connexion à PostgreSQL avec le `.env` racine ; ce n’est pas une suite de
validation du schéma ou des migrations. Les véritables intégrations doivent
être lancées avec leurs prérequis et leurs ressources de test dédiées.

### Vérifications GitHub des pull requests

Le [workflow de tests et de qualité](.github/workflows/code-quality.yml) lance
trois contrôles indépendants sur chaque pull request :

| Contrôle | Vérifications |
| --- | --- |
| Biome | Tests des conventions, puis lint et formatage non correctifs de l’ensemble du dépôt. Le tri des imports reste hors du contrôle bloquant pendant sa migration. |
| Tests des scripts | Suites Node ordinaires découvertes dans `scripts/`, dont l’assistant `.env` et les outils à données fictives. Les tests de conventions sont traités par le contrôle Biome. |
| Tests du workspace | Installation figée, génération Prisma, compilation, puis `pnpm test` pour les applications et packages qui proposent une suite. |

Les erreurs font échouer le contrôle correspondant ; aucun échec n’est masqué.
Une nouvelle mise à jour de la PR annule l’exécution devenue obsolète.
Le job du workspace utilise des paramètres de connexion fictifs, sans `.env`
personnel ni secrets de déploiement. Il ne démarre pas de service de données.

Les intégrations PostgreSQL/S3, les scripts `test:prisma` et les benchmarks
restent explicitement séparés. Les tests des applications nouvelles entrent
automatiquement dans le contrôle dès qu’elles déclarent un script `test`.
Le formatage et le tri des imports se contrôlent séparément ; leurs conventions
et leur activation progressive en CI sont décrites dans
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

Pour le parcours local, choisissez `2) Local` : l’infrastructure reste lancée
avec Docker, puis le lanceur recherche les dossiers `.services/apps/<service>/dist`.
Chaque application trouvée est démarrée en arrière-plan avec `node dist/index.js`,
depuis son dossier `.services/apps/<service>`. Les packages et les dossiers `dist`
imbriqués dans les dépendances ne sont pas lancés comme applications.

Pour fixer ces choix sans sélection interactive, dans un terminal à la racine,
remplacez `ID_DU_RUN` par un identifiant GitHub Actions et `CHEMIN_ENV` par votre
fichier de configuration dédié :

```sh
# Téléchargement des artefacts et lancement local avec la configuration choisie
bash scripts/run-artifacts.sh --mode local --run ID_DU_RUN --env-file CHEMIN_ENV
```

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
| Santé et aperçu des contrats HTTP | [Guide de ban-core-api](apps/ban-core-api/README.md) |
| Service postal et alimentation des références | [Guide postal](apps/postal-code/README.md) · [Import](apps/postal-code/IMPORT.md) |
| Contexte administratif des communes | [Guide de ban-district-admin](apps/ban-district-admin/README.md) |
| Clés de ciblage et registre des voies | [Guide de target-key](apps/target-key/README.md) · [Vérifications](apps/target-key/TESTING.md) |
