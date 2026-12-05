# @ban/ban-core-api

API BAN pour les dépôts BAL, les exports asynchrones et le lookup V1 en lecture MongoDB.

## Endpoints

- `POST /upload-bal`  
  Route interne de test : parse un fichier BAL (`multipart/form-data`) puis publie `{ id, rows }` sur RabbitMQ (`bal.parsed`).

- `POST /send-bal`  
  Route interne de test : parse un corps texte CSV puis publie `{ id, rows }` sur RabbitMQ (`bal.parsed`).

- `POST /bal/file`  
  Envoie un fichier BAL (`multipart/form-data`) brut au parser via `{ id, payload, filename }` sur RabbitMQ (`bal.uploaded`).

- `POST /bal/text`  
  Envoie un corps texte CSV brut au parser via `{ id, payload, filename }` sur RabbitMQ (`bal.uploaded`).

- `GET {API_BASE_URL}/api/data/full/{dep}`  
  Cree une demande d'export FULL asynchrone et renvoie un token de suivi.

- `GET {API_BASE_URL}/api/data/diff/{dep}`  
  Cree une demande d'export differentiel asynchrone et renvoie un token de suivi.

- `GET {API_BASE_URL}/api/reports/exports/{token}`  
  Retourne le rapport courant d'une demande d'export asynchrone.

La documentation OpenAPI des routes d'export est disponible dans [openapi.yaml](./openapi.yaml).

## Exports asynchrones

- **FULL — export complet** : photographie des objets actifs à l'instant `at`, pour le périmètre sélectionné.
- **DIFF — export différentiel** : changements consolidés entre `from` inclus et `to` exclu : créations, mises à jour et désactivations. Il permet d'actualiser un état de départ compatible.

Les routes d'export repondent en `202 Accepted`. Elles ne renvoient pas le fichier exporte directement.

Les paramètres de requête sont validés selon le type d'export : `at` pour un
FULL, `from` et `to` pour un DIFF, et `dataTypes` pour les deux. Le département
est fourni dans le chemin. Un paramètre inconnu entraîne une réponse `400` avec
le message `Unsupported query parameter: <nom reçu>`.

Le fonctionnement est le suivant :

1. `ban-core-api` valide la demande.
2. `ban-core-api` cree une ligne `ban.job_status` en `pending`.
3. `ban-core-api` publie `export.requested` dans RabbitMQ.
4. `ban-core-exporter` genere et stocke le fichier.
5. Le client suit la demande via `GET {API_BASE_URL}/api/reports/exports/{token}`.

Exemple :

```bash
API_BASE_URL=http://localhost:3000
TOKEN=<token>

curl "${API_BASE_URL}/api/data/full/33"
curl "${API_BASE_URL}/api/reports/exports/${TOKEN}"
```

## Démarrage

```bash
pnpm install
pnpm --filter @ban/ban-core-api run dev
```

## Variables d'environnement

Le service utilise `@ban/config` pour charger la config RabbitMQ via `.env` :
```env
RABBITMQ_HOST=localhost
RABBITMQ_PORT=5672
RABBITMQ_USER=guest
RABBITMQ_PASSWORD=guest
```

## Lookup V1 — 19.2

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
