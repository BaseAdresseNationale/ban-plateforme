# API des signalements

Le lot Step 18.c.1 reçoit des propositions et permet de les consulter. Il ne valide
pas ces propositions et ne les applique jamais aux objets BAN. Les anciens endpoints
BAL et FULL/DIFF BAN conservent leur contrat.

## Démarrer le service

Utiliser Node.js 24 et pnpm 10.12.4. La migration additive des signalements doit être
appliquée à une base de développement dédiée après vérification de son identité.
Le service utilise le pool PostgreSQL partagé de `@ban/api`, pas une connexion globale
supplémentaire. Les nouvelles factories HTTP et l'authentification n'ouvrent aucune
connexion au moment de leur import.

```sh
# Installer les versions verrouillées depuis la racine du dépôt.
pnpm install --frozen-lockfile

# Construire les packages partagés avant l'application.
pnpm build:packages

# Construire puis démarrer l'API avec la configuration explicite de développement.
pnpm --filter @ban/ban-core-api build
PG_URL='<URL PostgreSQL de développement dédiée>' HOST=127.0.0.1 \
  pnpm --filter @ban/ban-core-api dev
```

`HOST` vaut `0.0.0.0` par défaut, pour conserver le déploiement historique. Les essais
locaux doivent préciser `HOST=127.0.0.1` et un `PORT` libre dédié.

L'entrée historique du service charge la configuration du projet et nécessite aussi
RabbitMQ pour les endpoints BAL existants. Pour les signalements, `202` correspond à
une demande durable en PostgreSQL. Le relay, le parser et le writer doivent tourner
pour terminer les imports ; une indisponibilité RabbitMQ ne transforme pas cette
acceptation en succès métier. Le worker exporter est nécessaire aux exports dédiés.

## Tokens et droits

Chaque token opaque correspond à un producteur stable dans `ban.report_source`.
La base ne conserve que son empreinte SHA-256 dans `ban.report_token`. Le secret
est transmis avec `Authorization: Bearer <secret>` sur HTTPS, jamais dans le CSV
ni dans les paramètres d'URL. Un token absent, invalide ou révoqué renvoie `401` ;
un droit manquant renvoie `403`. Une source inactive invalide tous ses tokens.

- `submit` autorise le dépôt JSON et les imports de fichiers.
- `read` autorise la lecture des signalements de tous les producteurs et les exports.
- Les suivis d'import et d'export sont réservés au producteur propriétaire, même avec
  le droit `read`. Une demande d'un autre producteur renvoie `404`.

La source principale provient du token. `author` en JSON et `ban_report_author` en
CSV sont des chaînes déclaratives : nom, organisme, adresse mail ou référence libre.
Le token partagé n'identifie pas un utilisateur ProConnect. Aucune route de décision
n'est ouverte dans ce lot ; la future validation devra contrôler les communes
habilitées de l'utilisateur.

### Provisionner un lot de tokens

Le modèle [sources.example.json](sources.example.json) contient dix producteurs fictifs.
Adapter cette liste dans un fichier local avec des identifiants stables et les seuls
droits nécessaires. Le script ne charge aucun `.env`. Il exige une URL PostgreSQL et
deux chemins absolus fournis explicitement. Les sources existantes sont conservées et
les sources inactives ne sont pas réactivées. Un nouvel appel crée de nouveaux tokens
sans révoquer implicitement les précédents.

```sh
# Provisionner les tokens sur la base de développement dédiée déjà vérifiée.
# Le fichier de sortie doit être neuf ; les secrets n'apparaissent pas dans la console.
PG_URL='<URL PostgreSQL de développement dédiée>' \
  pnpm --filter @ban/ban-core-api reports:tokens -- \
  --sources '/chemin/absolu/sources-locales.json' \
  --output '/chemin/absolu/jetons-prives.json'
```

Le fichier de secrets est créé avec le mode `0600`. Le script refuse de remplacer un
fichier existant. Ne pas versionner ce fichier ni le copier dans les exemples ou les
logs. La désactivation de `ban.report_token.active` révoque un token ; son renouvellement
ne change pas l'identité du producteur ni le périmètre des références externes.

## Soumettre un signalement JSON

`POST /api/change-reports`, droit `submit`, reçoit un objet ou un tableau de 1 à 1000
objets. Les propriétés inconnues et les sources fournies par le client sont refusées.
Le corps est limité à 20 MiB. `reportedAt` exige un fuseau ; ce champ n'est pas la date
de réception. `changes` contient seulement les champs proposés. L'omission ne modifie
pas un champ ; `null` efface uniquement une valeur dont le schéma accepte l'effacement.
Le caractère spécial CSV `#` n'est pas un mécanisme de masquage JSON.
Pour une correction ciblée d'une traduction, utiliser `labelChanges`, par exemple
`{"fra":"Rue corrigée","eus":null}` : seules ces langues sont concernées.
`labels` remplace au contraire la liste entière ; les deux champs sont exclusifs.
`changes.updatedAt` représente la date métier de l'objet (`date_der_maj` en CSV),
distincte de `reportedAt`, qui date la déclaration du signalement.

```json
{
  "type": "address",
  "operation": "update",
  "targetId": "11111111-1111-4111-8111-111111111111",
  "districtId": "22222222-2222-4222-8222-222222222222",
  "externalRef": "correction-numero-12",
  "author": "Organisme fictif",
  "reportedAt": "2026-12-01T10:30:00+01:00",
  "changes": { "number": 12 }
}
```

La réponse `202` contient `response.id`, `response.status = pending` et
`response.format = json`. Elle ne contient pas encore d'identifiant de signalement.
Le résultat est consultable sur `GET /api/change-reports/imports/{importId}`.

Les opérations sont `create`, `update` et `disable`. Les UUID sont des UUIDv4. Une
désactivation ne porte que les identifiants et les métadonnées de contribution.
Les propositions multipositions suivent le [contrat CSV](csv.md) : une position cible
la principale, plusieurs représentent l'ensemble proposé. Le champ JSON `positionMode`
est déduit de cette cardinalité (`main` pour une position, `all` pour plusieurs).
S'il est fourni, il doit correspondre au nombre de positions. Il ne permet pas de
cibler une position secondaire ni de supprimer les secondaires avec une seule ligne.

## Importer un fichier

`POST /api/change-reports/imports`, droit `submit`, accepte :

- `text/csv` : fichier CSV brut ;
- `application/x-ndjson` ou `application/ndjson` : un objet JSON canonique par ligne ;
- `multipart/form-data` : un fichier `file` et, facultativement, un champ `format`
  valant `csv` ou `ndjson`. À défaut, l'extension du fichier détermine le lecteur.

L'UTF-8 est obligatoire. Limites : 20 MiB, 100000 lignes et 1000 signalements normalisés
par import. Les erreurs sont regroupées par signalement ; un groupe invalide n'empêche
pas nécessairement les autres d'être enregistrés.

```sh
# Envoyer le fichier avec un token de test fourni hors du dépôt.
curl --fail-with-body \
  -H "Authorization: Bearer ${REPORT_TOKEN}" \
  -H 'Content-Type: text/csv' \
  --data-binary @'/chemin/absolu/signalements.csv' \
  'http://127.0.0.1:3000/api/change-reports/imports'

# Consulter le résultat du même producteur après traitement asynchrone.
curl --fail-with-body \
  -H "Authorization: Bearer ${REPORT_TOKEN}" \
  'http://127.0.0.1:3000/api/change-reports/imports/<identifiant-import>'
```

Le suivi comporte `status`, `total`, `accepted`, `errors` et les dates techniques.
Les états sont `pending`, `processing`, `success`, `partial`, `error`. Chaque erreur
comporte `row`, `code` et un message sans réémission des données privées.
Le payload d'import et les tokens ne sont jamais exposés par ce suivi.

Une référence externe identique chez le même producteur désigne le même signalement.
La retransmission du même contenu est idempotente. Réutiliser cette référence avec
une proposition différente est une erreur et ne remplace pas la proposition initiale.

## Consulter les signalements

`GET /api/change-reports/{reportId}` retourne le signalement courant avec sa source,
son auteur déclaré, sa proposition, sa référence initiale, son statut et sa révision.

`GET /api/change-reports?commune_insee=96001&status=pending&limit=50` liste les
signalements destinés à la commune identifiée par son UUID BAN. La source et le nom de
la commune ne servent pas à ce rattachement. Tous les filtres sont facultatifs.

La liste est ordonnée par UUID croissant. `limit` vaut 50 par défaut, au maximum 100.
La réponse contient `items` et `nextCursor`. Transmettre ce curseur dans `cursor` pour
la page suivante. Les modifications concurrentes peuvent changer l'état des objets
entre deux pages ; il ne s'agit pas d'une photographie transactionnelle.

Les statuts métier de ce lot sont `pending`, `obsolete` et `conflict`. Les erreurs
techniques d'import ne sont pas des décisions de refus du producteur.

## Demander un export dédié

- `GET /api/data/change-reports/full/{dep}` : photographie courante des signalements.
- `GET /api/data/change-reports/diff/{dep}` : propositions comparées aux objets BAN actifs.
- `GET /api/change-reports/exports/{exportId}` : suivi privé du producteur demandeur.

Ces routes exigent `read`. Le chemin accepte de 1 à 10 codes département séparés par des
virgules. Les paramètres temporels `from`, `to`, `at` et les autres requêtes non
documentées sont refusés. Le DIFF ne représente pas une période de changements.

La réponse initiale `202` contient `id`, `exportType` et `status = pending`. Le suivi
évolue vers `processing`, `success` ou `error`. À réussite, utiliser `report.output`
pour localiser le fichier ; ne pas reconstruire son chemin ou sa clé de stockage.
La cadence d'exploitation convenue est un FULL le premier lundi du mois et un DIFF
chaque lundi ; les routes restent utilisables à la demande.

## Tester

```sh
# Exécuter les suites unitaires HTTP, authentification, provisionnement et contrats.
# Elles utilisent des dépendances injectées, sans écoute réseau ni base de données.
pnpm --filter @ban/ban-core-api test
```

Le contrat complet est dans [openapi.yaml](openapi.yaml), également référencé par
l'OpenAPI principal du microservice. Les essais PostgreSQL/RabbitMQ de bout en bout
relèvent des procédures dédiées au lot et de ressources jetables isolées.
