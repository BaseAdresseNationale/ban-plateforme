# Conventions et qualité du code

Le monorepo utilise **Biome 2.6.7**, verrouillé dans pnpm, pour le lint, le
formatage et le tri des imports. TypeScript et les tests restent nécessaires
pour vérifier les types et les comportements.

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

## Travailler sur une app

Installer l’extension VS Code recommandée **Biome** pour activer formatage,
corrections sûres et tri des imports lors d’une sauvegarde explicite.

```sh
pnpm check apps/ban-core-writer/src
pnpm check:fix apps/ban-core-writer/src
pnpm test:quality
pnpm build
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

`pnpm lint` sans chemin inspecte le dépôt entier et doit réussir sans erreur.
Les avertissements et informations restent visibles pendant la migration progressive.
`pnpm check` vérifie aussi le formatage et le tri des imports ; son exécution globale
peut encore échouer sur les fichiers qui n’ont pas été migrés. Ne pas lancer
un formatage global au milieu des travaux en cours.

Les comparaisons strictes doivent préserver le traitement des valeurs absentes :
remplacer `value == null` par `value === null || value === undefined`, et
`value != null` par `value !== null && value !== undefined`. Les valeurs métier
comme `0`, `false` et la chaîne vide ne sont pas assimilées à une absence.

La CI exécute `pnpm lint` sur l’ensemble du dépôt, sans réécriture des fichiers.
Les erreurs de lint bloquent le contrôle ; les avertissements restent visibles.
Le formatage et le tri des imports se vérifient séparément et restent hors du
contrôle bloquant pendant leur migration. Leur activation en CI nécessite
la remise en conformité préalable des fichiers existants.

Pour reproduire le contrôle de lint de la CI :

```sh
pnpm lint
```

Pour préparer le contrôle complet des changements committés, fournir la bonne base :

```sh
pnpm check:changed --since=origin/main
```

Cette commande vérifie le lint, le formatage et le tri des imports ; elle reste
distincte du contrôle de lint de la CI et peut signaler la dette de présentation.
Adapter `origin/main` à la branche cible réelle pour une PR empilée.

`--changed` vise les changements **committés** ; utiliser `--staged` ou un chemin
explicite pour le travail non committé. Sans `--since`, la référence est `main`.
Les sources générées, sorties de build, migrations SQL, données, lockfile et
Markdown sont exclus de Biome. Les schémas JSON maintenus à la main restent inclus.

Pour chaque app, séparer si possible le commit de formatage/tri des corrections
de logs et de code. Une fois le formatage et le tri des imports conformes,
ces contrôles complets pourront devenir bloquants dans la CI.

## Tests et qualité sur GitHub

Le workflow [Tests and code quality](.github/workflows/code-quality.yml)
s’exécute sur les pull requests avec Node.js 24 et le pnpm verrouillé dans le
manifeste. Ses trois jobs indépendants affichent des résultats distincts :

- **Biome** : tests des conventions et lint non correctif de l’ensemble du
  dépôt. Le formatage et le tri des imports restent des contrôles distincts,
  hors du contrôle bloquant pendant leur migration.
- **Tests des scripts** : découverte des fichiers `*.test.mjs` de `scripts/`,
  hors `*.postgres.test.mjs` et conventions déjà testées par Biome.
  Cela inclut les tests de l’assistant `.env` et des outils sans services réels.
- **Tests du workspace** : génération du client Prisma, compilation de toutes
  les applications et dépendances, puis suites `test` des packages du workspace.

Le dernier job reçoit uniquement des valeurs fictives pointant sur le loopback.
Les migrations ne sont pas exécutées ; la génération Prisma lit le schéma local.
Les intégrations PostgreSQL/S3 et les benchmarks restent des commandes opt-in,
avec les ressources dédiées décrites dans les guides des composants.

Pour examiner une exécution, ouvrir la PR, puis **Checks** et le job concerné.
Les logs permettent de distinguer installation, génération, compilation et
tests. Un contrôle en échec ne doit pas être contourné en ignorant une suite
ou en masquant son code de sortie. Une exécution rendue obsolète par un nouveau
commit est annulée, puis remplacée par celle du nouveau contenu.
