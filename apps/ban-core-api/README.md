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

## Alertes et notifications

Sans `BAN_REPORT_ENABLED` ou avec `0`, la façade ne monte aucune route d’alerte,
même si une ancienne URL reste configurée. Pour activer la collecte, définir
`BAN_REPORT_ENABLED=1`, `BAN_REPORT_URL` et `BAN_REPORT_INTERNAL_TOKEN`. Les jetons clients sont fournis dans
`BAN_API_AUTHORIZED_TOKENS`, séparément du secret interne. Les contrats sont dans
[OpenAPI](src/routes/alerts/openapi.yaml), le démarrage et la recette isolée dans
le [README du microservice](../ban-report/README.md). La gestion des abonnements
utilise aussi une session active dans `X-Ban-Session`. Voir la [procédure de reprise](../ban-report/README.md#reprendre-les-abonnements-des-agents).

Le contrat assemblé expose les trois schémas d’authentification des alertes.
Pour consulter les abonnements, utiliser le jeton client avec la session BAN,
ou un jeton de compte technique. Le filtre administrateur utilise l’identifiant
du propriétaire, distinct de son courriel.

Utiliser HTTPS hors boucle locale et hors service Docker interne `ban-report`.
La limite de 128 Kio des révisions s’applique au corps reçu et au JSON UTF-8
renvoyé au service. Un dépassement renvoie `413` avant transmission.

Au démarrage direct de la façade, une liste absente ou vide n’autorise
aucun client à déposer une révision. Les entrées vides entre virgules sont
ignorées. Un jeton non vide mal formé reste une erreur de configuration.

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

## Disponibilité partielle

Avec une configuration valide, l’API ouvre son port même si un service est indisponible.
Le message `[ban-core-api] ready` indique que le serveur HTTP écoute.
Utilisez `/ping` pour savoir si le processus répond et `/health` pour diagnostiquer
ses dépendances. Un répartiteur qui retire toutes les instances sur un échec de
`/health` rendrait aussi indisponibles les routes encore utilisables.

| Dépendance indisponible | Fonctions affectées |
|---|---|
| MongoDB | Consultation Lookup |
| RabbitMQ | Dépôts BAL et demandes d’exports FULL/DIFF |
| PostgreSQL | Demandes d’exports FULL/DIFF et consultation de leurs rapports |

Un échec de connexion donne une réponse 503 sur les routes concernées. Les requêtes
valides indépendantes restent utilisables. Le retour des services ne nécessite pas
de relancer l’API. Une configuration manquante ou syntaxiquement invalide reste à
corriger avant démarrage. Un lanceur qui attend des services sains **avant** de créer
le conteneur peut encore retarder le premier démarrage.

MongoDB et PostgreSQL se reconnectent à la prochaine utilisation. Une requête
`/health` déclenche un ping MongoDB et une requête SQL et consulte l’état de la
connexion RabbitMQ. Les sondes simultanées partagent les mêmes contrôles. Un état
sain ne valide ni les droits métier, ni les files destinataires, ni le contenu publié.

Au démarrage, l’API attend au plus une seconde l’initialisation de RabbitMQ. En cas
d’échec, elle réessaie sans tentative concurrente, après 1, 2, 4, 8, 16 puis 30 secondes
entre essais. Chaque tentative échouée interrompt aussi sa connexion partielle,
y compris en cas de déclaration de file incompatible. Après le premier succès,
Rascal prend en charge les reconnexions.
L’API exige une confirmation et un routage avant de répondre 202. Une confirmation
perdue laisse le résultat incertain. Vérifiez le traitement avant tout nouvel envoi
pour éviter un doublon. Le service ne rejoue pas automatiquement la demande HTTP.

Pour FULL et DIFF, si l’enregistrement a réussi avant la perte de confirmation,
la réponse 503 contient `response.token`. Consultez `GET /api/reports/exports/{token}`
avec ce jeton, même si la publication du message n’a pas été confirmée. Une demande
déjà en traitement conserve son état. Un rapport encore en attente ou marqué en
erreur de livraison ne prouve pas l'absence de traitement. Avant l'enregistrement
du suivi, un refus 503 ne fournit pas de jeton.

Pour les vérifications, voir la [recette de disponibilité](docs/lookup/README.md#disponibilité-partielle).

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
