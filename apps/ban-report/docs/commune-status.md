# Statuts croisés des communes

`ban-report` calcule les statuts ; `ban-core-api` expose les lectures publiques
GET/POST `/api/alerts/statuts-communes`, sans compte ni jeton client comme dans le
contrat historique. Les appels internes restent protégés par le jeton du service.
[Spécification OpenAPI publique](../../ban-core-api/openapi.yaml) et
[paramètres/réponses du fragment](../../ban-core-api/src/routes/alerts/openapi.yaml).

## Sources et cohérence

- PostgreSQL : les révisions réelles de `ban.revisions`, avec les mêmes priorités
  et bornes historiques (500 erreurs, 1000 avertissements).
- Dépôt : `GET current-revisions`, cache valide dix minutes et requêtes simultanées
  regroupées. Tableau direct ou enveloppe `data`/`revisions` acceptés. Un tableau
  vide signifie absence ; panne, format invalide ou identifiant inutilisable
  signifient indisponibilité, jamais « Aucune révision » ou « Valide ».
  Un code commune peut être une chaîne ou un entier, complété à gauche par
  des zéros si nécessaire. Une seule ligne avec un code absent, entouré
  d’espaces ou hors du périmètre historique (par exemple `96001`) invalide
  toute la réponse. Aucune liste partielle n’est mise en cache. La prochaine
  consultation interroge de nouveau le Dépôt.
  Les erreurs techniques gardent le HTTP `500` historique ; la correction évite
  le faux succès que produisait auparavant une panne Dépôt avalée.
- Mongo : contrat de publication lookup **schemaVersion 1**, exclusivement
  `lookupAliases`, `lookupManifests`, `lookupDocuments`. Un alias communal n'est
  visible que si sa version correspond au manifeste actif ; le document doit
  appartenir à cette même version et commune. Aucun import du writer, collection
  de préparation, jointure BAL ni écriture Mongo.

Le service et l’API Lookup partagent le même lecteur dans `@ban/shared-lib`.
Chaque service garde sa connexion MongoDB et ses délais. Le lecteur valide le
manifeste et le document communal **complet**, y compris les voies. Cela augmente
le volume lu pour les grandes communes. La réponse ne reprend que le nom,
l’identifiant et la date de révision, ainsi que les quatre compteurs.

Un document préparé reste invisible avant la bascule. Sans alias connu, la
commune est absente. Si des alias existent sans version active correspondante,
le lecteur essaie trois fois et exige les mêmes communes et versions de
manifeste aux deux derniers passages pour conclure à l’absence. Une publication
instable, ambiguë ou invalide entraîne un HTTP `500`, même si ses seules
statistiques semblent valides. La cohérence s’apprécie commune par commune.

Sans commune publiée, les statistiques restent absentes. Une commune publiée
sans révision ne devient jamais valide par comparaison de deux valeurs nulles.
Dans une requête POST, le tableau `cogs` accepte les chaînes et les nombres.
Les autres valeurs sont ignorées sans conversion, même dans une liste mixte.
Les entrées valides conservent leur ordre et leurs doublons, limite 1000 avant
déduplication. Aucun dépassement de liste ou d'alias n'est tronqué en silence.

## Configuration et droits

Utiliser le [modèle de configuration](../.env.example). Fournir ensemble :

| Variable | Rôle |
| --- | --- |
| `BAN_REPORT_LOOKUP_MONGO_URI` | Connexion explicite vers la publication lookup |
| `BAN_REPORT_LOOKUP_MONGO_DB` | Base contenant les trois collections publiées |
| `API_DEPOT_URL` | URL de base HTTP(S), complétée par `current-revisions` |

Sans ces trois variables, les deux routes répondent `500` ; la collecte et les
lectures d'historique restent disponibles. Une configuration partielle ou mal
formée est refusée au démarrage. Aucun `.env` n'est chargé automatiquement.
Le client Mongo est créé explicitement, se connecte à la demande puis se ferme
avec le serveur. Une panne Mongo n'empêche pas le démarrage de la collecte.

Le rôle Mongo doit avoir seulement l'action `find` sur chacune des trois
collections, sans droit de création d'index, écriture ou suppression. Le producteur
reste responsable de publier le contrat et ses index. Les statuts partagent
le pool PostgreSQL avec la collecte. Chaque instance admet deux consultations
simultanées, qui empruntent au plus quatre des dix connexions par défaut.
Au-delà, le service répond immédiatement `500` sans ajouter de travail en file.
Les transactions de lecture utilisent `READ ONLY`, un délai SQL local de
trois secondes et un délai de verrou d’une seconde.

Budget total : quinze secondes côté service, vingt côté façade ; aucune reprise
HTTP automatique. Mongo : huit lectures simultanées, douze secondes au total,
2,5 secondes par opération et 1000 alias maximum. Dépôt : cinq secondes et 16 Mio.
À l’échéance, le service annule Mongo et détruit toute connexion PostgreSQL
bloquée, y compris pendant `BEGIN`, `COMMIT` ou `ROLLBACK`. Si une acquisition
est encore en file, elle compte dans la limite jusqu’à son règlement. Une
connexion obtenue tardivement est rendue sans exécuter de SQL.
Les erreurs et URI privées ne sont jamais renvoyées au client.

## Vérifications automatisées

Dans un terminal à la racine, Node.js/pnpm selon les manifestes, dépendances
construites selon le README du service :

```sh
# Contrats métier, validation Lookup et façade, sans services
pnpm exec vitest run apps/ban-report/src apps/ban-core-api/src/routes/alerts apps/ban-core-api/src/lookup
# Vérification de la spécification publique et des contrats d’exports
pnpm exec vitest run apps/ban-core-api/src/routes/openapi-export-contract.test.ts
# Compilation des deux composants
pnpm --filter @ban/ban-report build
pnpm --filter @ban/ban-core-api build
# Qualification Mongo/PostgreSQL/Dépôt/HTTP réels sur ressources jetables
RUN_BAN_REPORT_STATUS_INTEGRATION_TESTS=1 pnpm exec tsx apps/ban-report/test/status.integration.mts
```

Le contrôle automatisé vérifie aussi la libération d’une connexion PostgreSQL
interrompue, le refus d’un document publié sans voies et le filtrage des entrées
POST mal formées. Les tests unitaires simulent les blocages réseau à chaque
commande et les bascules répétées de manifeste.

L'intégration transversale relie réellement les frontières de stockage et HTTP,
d'où son fichier distinct des tests unitaires homonymes. Elle exige Docker local
et les images `postgres:17-alpine`/`mongo:6` déjà présentes ; aucun téléchargement.
Noms et labels uniques, tmpfs, ports loopback libres, vérification des destinations
avant seed, puis retrait ciblé par identité. Le compte Mongo de lecture est limité
aux trois collections ; une écriture est effectivement refusée pendant l'essai.
Les documents fictifs respectent le contrat publié ; aucun service métier externe,
worker ni RabbitMQ n'est utilisé. Le routeur des abonnements est également monté
pour vérifier que son contrôle de compte ne protège pas accidentellement ces
lectures publiques ; son stockage et ses livraisons ne sont pas exercés. Aucun export FULL/DIFF ou stockage writer modifié.

## Recette manuelle

Dans un terminal A à la racine, mêmes prérequis Docker et dépendances :

```sh
# Création automatique des stockages et serveurs HTTP exclusivement fictifs
RUN_BAN_REPORT_STATUS_INTEGRATION_TESTS=1 pnpm exec tsx apps/ban-report/test/status.integration.mts --review
```

Le parcours automatisé est d'abord vérifié, puis le harnais affiche son URL et
attend. Aucun fichier n'est créé. Il utilise un montage réduit des vrais modules,
sans démarrer les autres flux BAL/exports. Dans un terminal B à la racine,
remplacer la valeur puis la conserver pour ces appels :

```sh
# Configuration de l'URL affichée dans le terminal A
export BAN_REPORT_STATUS_REVIEW_URL='<URL affichée>'
# Consultation des deux communes fictives
curl --include "$BAN_REPORT_STATUS_REVIEW_URL/api/alerts/statuts-communes?cogs=2A999,2B999"
# Consultation équivalente depuis une liste JSON
curl --include "$BAN_REPORT_STATUS_REVIEW_URL/api/alerts/statuts-communes" \
  --header 'Content-Type: application/json' --data '{"cogs":["2A999","2B999"]}'
# Vérification du refus d'une liste sans code valide
curl --include "$BAN_REPORT_STATUS_REVIEW_URL/api/alerts/statuts-communes?cogs=invalide"
```

Attendre deux `200`, avec `response.statuts` dans le même ordre : `2A999` est
« Valide », affiche la révision `current-fictional`, deux numéros et 50 % certifiés ;
`2B999` est « Aucune révision », sans statistiques. Le troisième appel répond `400`
sans URI ni erreur SQL. Aucun jeton client n'est requis pour ces lectures publiques.
Revenir au terminal A et appuyer sur Entrée pour arrêter les trois serveurs et
retirer uniquement les conteneurs identifiés. Une interruption brutale peut
nécessiter le retrait manuel des seuls noms/labels affichés par l'essai.

Recette exécutée séparément le 11 décembre 2026 : GET `200`, POST `200`,
code invalide `400`, puis arrêt des serveurs et retrait vérifié des conteneurs.
Qualification automatisée Mongo/PostgreSQL/Dépôt/HTTP réussie le même jour.
Le montage réduit des alertes a été testé, pas l'application core BAL/exports
complète ni une stack déployée.

Recette répétée le 19 décembre 2026 avec Node.js 26.15.0, pnpm 12.29.0 et
le pilote MongoDB 7.10.0. Les lectures GET et POST ont répondu `200` avec
les mêmes statuts. La commune `2A999` affichait deux numéros, dont 50 %
certifiés, et `2B999` affichait « Aucune révision ». Le code invalide a
donné `400`. Le contrat automatisé a exercé la bascule de manifeste et
les erreurs Dépôt avant la recette. Les ressources dédiées ont été retirées
après vérification de leur identité.
