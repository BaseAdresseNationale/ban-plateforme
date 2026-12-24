# @ban/ban-core-api

Service HTTP de BAN Platform : santé, exports FULL/DIFF et acheminement des BAL.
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

Depuis la racine du monorepo, avec Node.js 26 LTS et pnpm 12 :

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
