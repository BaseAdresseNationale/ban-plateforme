# @ban/ban-core-api

Service HTTP de BAN Platform : santé, exports FULL/DIFF, acheminement des BAL
et lookup V1 en lecture MongoDB.
Les entrées BAL sont `/bal/file` et `/bal/text` : elles transmettent le CSV brut
au service `bal-parser`. Les anciennes routes `/upload-bal` et `/send-bal` ne
sont plus montées et répondent 404.

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Fichier ou texte"] --> B["ban-core-api"] --> C["CSV en file"]
  classDef etape fill:#a5b2c7,stroke:#64748b,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  class B etape
  class A,C donnee
```

Si l’API répond `202`, la lecture et les contrôles du fichier restent à faire.

## Documentation des API

Les contrats HTTP (paramètres, réponses et exemples) sont décrits dans
[openapi.yaml](openapi.yaml), avec un YAML par famille près du code des routes.
Le README décrit uniquement l’utilisation du service et de ses outils.

Depuis la racine du monorepo, utilisez les versions de Node.js et pnpm indiquées
dans les champs `engines` et `packageManager` du [manifeste racine](../../package.json).

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @ban/ban-core-api docs:dev
pnpm --filter @ban/ban-core-api docs:check
pnpm --filter @ban/ban-core-api docs:build
```

`docs:dev` affiche une URL locale sur un port libre (`--port 8123` facultatif).
Ouvrir cette URL dans le navigateur ; arrêt avec `Ctrl+C`. Les YAML sont
actualisés automatiquement et les appels API sont désactivés. Aucun `.env`
ou service métier n’est nécessaire à cet aperçu.

`docs:check` valide le contrat et ses références locales. `docs:build` produit
`dist/docs/openapi.json`, généré et ignoré par Git.

## Tests et démarrage

Tests documentaires et Santé sans service ni configuration métier :

```sh
pnpm --filter @ban/ban-core-api exec vitest run src/routes/health src/documentation src/routes/openapi-export-contract.test.ts
```

Le démarrage de l’API complète nécessite les packages internes construits et
la configuration des services du projet (voir [le modèle d’environnement](../../.env.example)) :

```sh
pnpm --filter @ban/ban-core-api dev
```

## Lookup V1

`GET /api/lookup/v1/:id` lit exclusivement les représentations préparées et publiées
par `ban-core-writer`. Le routeur ne consulte ni PostgreSQL ni référentiel externe et
ne recalcule aucune statistique, projection ou information géographique. Il lit un
payload entier d’une seule version communale dans les trois collections de lecture.
Les anciens documents `addresses`, `commonToponyms` et `districts` ne sont pas utilisés.

Le contrat HTTP complet, ses représentations et ses erreurs sont dans
[OpenAPI lookup](docs/lookup/openapi.yaml), référencé depuis [OpenAPI racine](openapi.yaml).
Les procédures, la recette et les écarts historiques sont dans le [guide lookup](docs/lookup/README.md).

Le démarrage usuel conserve les routeurs BAL, exports et rapports. Sa fabrique Express
est importable sans environnement, connexion ou écoute ; les modules métier existants
sont chargés seulement au démarrage explicite de `src/index.ts`.
