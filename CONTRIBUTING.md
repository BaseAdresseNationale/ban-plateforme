# Contribuer à BAN-Plateforme

Le monorepo utilise **Biome 2.6.11**, verrouillé dans pnpm, pour le lint, le
formatage et le tri des imports. TypeScript et les tests restent nécessaires
pour vérifier les types et les comportements.

## Nommer une branche

Préférer la forme `type/sujet-principal`. Choisir un sujet court et séparer les
mots par des tirets.

- `fix/chargement-configuration` pour corriger un défaut.
- `feature/export-par-commune` pour ajouter une fonctionnalité.
- `docs/installation-locale` pour mettre à jour la documentation.

Omettre le nom de l’outil d’IA utilisé pour créer une branche.

## Versions et dépendances

Node.js est verrouillé dans `.nvmrc` et pnpm dans le champ `packageManager`
du manifeste racine. Les guides indiquent leurs majeures : Node.js 26 LTS et pnpm 12.
Les plages `engines` précisent les versions compatibles ; les références exactes
sélectionnent les versions utilisées pour construire et tester.

La CI lit ces deux références, et `scripts/node-version.sh` fournit la version
Node.js exacte aux images générées par les workflows et lanceurs. Pour actualiser
Node.js, modifier `.nvmrc` ; pour pnpm, modifier `packageManager` puis
régénérer le lockfile avec la version choisie. Adapter les contraintes `engines`
si nécessaire et relancer les contrôles. Les comptes rendus de tests conservent
les versions complètes réellement utilisées.

Le fichier `.nvmrc` contient uniquement une version Node.js complète
(`majeure.mineure.correctif`). Avec nvm, `nvm install` et `nvm use` lisent
cette référence depuis la racine du dépôt. Les autres gestionnaires compatibles
peuvent utiliser le même fichier.

La configuration du workspace est dans `pnpm-workspace.yaml` ; `.npmrc` est réservé
aux réglages de registre et d’authentification, sans secret versionné.

Les dépendances externes utilisées par plusieurs packages avec une même plage de
versions partagent une entrée dans `catalog`, dans `pnpm-workspace.yaml`. Chaque
consommateur la déclare dans son `package.json` avec la valeur `catalog:`. Le
manifeste racine suit la même règle pour les dépendances qu’il utilise. Les
dépendances propres à un package déclarent leur plage dans son manifeste et les
packages internes se lient avec `workspace:*`.

Pour modifier une plage partagée, éditer le catalogue puis lancer `pnpm install`
depuis la racine pour mettre à jour `pnpm-lock.yaml`. Vérifier les résolutions et
tester les packages concernés.

`allowBuilds` autorise uniquement les scripts nécessaires à Prisma, esbuild et SQLite.
Les copies injectées des packages internes sont synchronisées après leur compilation.
L’installation conserve un store virtuel local au projet. Les protections de pnpm,
dont le délai par défaut de 24 heures après publication d’une dépendance, restent actives.

La version de TypeScript doit respecter les contraintes des bibliothèques et du
générateur de déclarations tsup. Celui-ci utilise l’API JavaScript du compilateur ;
une version native sans cette API ne peut pas le remplacer directement.

## Conventions communes

- Deux espaces, guillemets simples en JavaScript/TypeScript, fins de ligne LF,
  largeur de 100 caractères et points-virgules uniquement si nécessaires.
  Ce style est inspiré de StandardJS, sans en reproduire toutes les règles.
- Règles recommandées Biome, `const` préféré à `let`, pas de `var`, égalité
  stricte, imports/variables inutilisés refusés et modules natifs en `node:`.
- Les imports réservés aux types utilisent `import type` ou le modificateur
  `type` déterminé par Biome. Les imports `.js` requis par NodeNext sont conservés.
- Les imports sont regroupés dans cet ordre, séparés par une ligne vide :
  modules Node.js, dépendances externes, packages `@ban/*`, chemins locaux.
  Les identifiants importés sont triés lexicographiquement.
- Les imports à effets de bord, comme `import 'dotenv/config.js'`, conservent
  leur ordre et séparent les blocs de tri. Ne pas les déplacer automatiquement.
- `any` et les règles expérimentales sur les promesses sont signalés en
  avertissement pendant la migration. Leur correction et leur éventuel passage
  en erreur se décident app par app, sans masquer les diagnostics.

## Compilation et paquets de production

Les applications compilées par TypeScript utilisent `tsconfig.build.json` pour
émettre uniquement le code de production. `tsconfig.json` conserve toutes les
sources, y compris les tests : après `pnpm build`, `pnpm typecheck` les vérifie
sans produire de fichiers, en utilisant les déclarations des packages construits.
Les suites Vitest exécutent ensuite directement les tests de `src`.

Chaque build remplace son propre `dist` ; ce dossier est une sortie compilée,
pas un emplacement pour des données applicatives. Les packages tsup partent de
leur entrée publique et nettoient également leurs anciennes sorties.
`pnpm build:check` contrôle les entrées produites et refuse les tests ou outils
de développement compilés.

Les champs `files` des manifestes limitent le contenu des paquets et déploiements
aux sorties utiles. Les sites documentaires générés sont exclus des paquets de
production, même après une prévisualisation locale. Le package Prisma conserve
son schéma, ses migrations, sa configuration et son script de bootstrap.

Chaque service déclare les paquets qu’il importe à l’exécution dans ses
`dependencies`. `pnpm deploy --prod` installe les dépendances du service et de
ses packages, dans un dossier autonome.

`pnpm test:artifacts` exige un workspace déjà construit. Il vérifie les vrais
paquets ou dossiers de déploiement, le retrait des anciennes sorties de tests,
et le maintien du contrôle de leurs types. Il vérifie aussi la résolution de
Dotenv pour les routes de l’API, le chargement de la configuration Prisma,
l’import de Rascal et du client Prisma dans l’artefact de l’exporter, et la
résolution des dépendances des déclarations publiques de `@ban/api`.
Ces contrôles s’exécutent sans démarrer les services.

## Travailler sur une app

Installer l’extension VS Code recommandée **Biome** pour activer formatage,
corrections sûres et tri des imports lors d’une sauvegarde explicite.

```sh
pnpm check apps/ban-core-writer/src
pnpm check:fix apps/ban-core-writer/src
pnpm test:quality
pnpm build
pnpm typecheck
pnpm test:artifacts
```

`check:fix` applique seulement les corrections considérées sûres par Biome.
Relire le diff, puis lancer les tests du composant. Les corrections automatiques
ne garantissent ni le comportement métier ni l’absence de secrets dans les logs.
Les logs doivent exclure credentials, URI de connexion et payloads complets.

Pour traiter uniquement des fichiers déjà ajoutés à l’index Git :

```sh
pnpm check --staged
```

## Migration progressive et CI

`pnpm lint` et `pnpm format:check` sans chemin inspectent le dépôt entier et
doivent réussir sans erreur.
Les avertissements et informations restent visibles pendant la migration progressive.
`pnpm check` ajoute le tri des imports ; son exécution globale peut encore échouer
sur les imports qui n’ont pas été migrés. Utiliser un chemin explicite pour éviter
de mélanger une correction ciblée à une réorganisation des imports sans rapport.

Les comparaisons strictes doivent préserver le traitement des valeurs absentes :
remplacer `value == null` par `value === null || value === undefined`, et
`value != null` par `value !== null && value !== undefined`. Les valeurs métier
comme `0`, `false` et la chaîne vide ne sont pas assimilées à une absence.

La CI exécute `pnpm lint` sur l’ensemble du dépôt, sans réécriture des fichiers.
Les erreurs de lint bloquent le contrôle ; les avertissements restent visibles.
Le formatage est vérifié séparément par `pnpm format:check` et bloque également
la CI. Le tri des imports reste hors du contrôle bloquant pendant sa migration :
il peut modifier l’ordre d’initialisation des modules et demande une relecture
distincte. Ne pas le confondre avec la présentation du code.

Pour reproduire les contrôles de lint et de formatage de la CI :

```sh
# Vérification des règles de code, sans réécriture
pnpm lint
# Vérification de la présentation, sans réécriture ni tri des imports
pnpm format:check
```

Pour préparer le contrôle complet des changements committés, fournir la bonne base :

```sh
pnpm check:changed --since=origin/main
```

Cette commande vérifie le lint, le formatage et le tri des imports ; elle reste
distincte des contrôles séparés de la CI et peut signaler des imports à réorganiser.
Adapter `origin/main` à la branche cible réelle pour une PR empilée.

`--changed` vise les changements **committés** ; utiliser `--staged` ou un chemin
explicite pour le travail non committé. Sans `--since`, la référence est `main`.
Les sources générées, sorties de build, migrations SQL, données, lockfile et
Markdown sont exclus de Biome. Les schémas JSON maintenus à la main restent inclus.

Pour chaque app, séparer les commits de formatage, de tri des imports et de
corrections de logs ou de code. Une fois les imports conformes et leur ordre
d’initialisation vérifié, le contrôle complet pourra devenir bloquant dans la CI.

## Tests et qualité sur GitHub

Le workflow [Tests and code quality](.github/workflows/code-quality.yml)
s’exécute sur les pull requests avec Node.js 26 LTS et le pnpm verrouillé dans le
manifeste. Ses trois jobs indépendants affichent des résultats distincts :

- **Biome** : tests des conventions, lint et formatage non correctifs de
  l’ensemble du dépôt. Le tri des imports reste distinct, hors du contrôle
  bloquant pendant sa migration.
- **Tests des scripts** : découverte des fichiers `*.test.mjs` de `scripts/`,
  hors `*.postgres.test.mjs` et conventions déjà testées par Biome.
  Cela inclut les tests de l’assistant `.env` et des outils sans services réels.
- **Tests du workspace** : génération du client Prisma, contrôle des types des
  sources et tests, compilation des sorties de production, suites `test` et
  vérification des véritables archives et déploiements du workspace.

Le dernier job reçoit uniquement des valeurs fictives pointant sur le loopback.
Les migrations ne sont pas exécutées ; la génération Prisma lit le schéma local.
Les intégrations PostgreSQL/S3 et les benchmarks restent des commandes opt-in,
avec les ressources dédiées décrites dans les guides des composants.

Pour examiner une exécution, ouvrir la PR, puis **Checks** et le job concerné.
Les logs permettent de distinguer installation, génération, compilation et
tests. Un contrôle en échec ne doit pas être contourné en ignorant une suite
ou en masquant son code de sortie. Une exécution rendue obsolète par un nouveau
commit est annulée, puis remplacée par celle du nouveau contenu.
