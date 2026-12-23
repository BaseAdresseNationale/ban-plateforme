# Alimenter le service postal

Commande locale explicite, sans téléchargement ni `.env` automatique. Les deux fichiers
forment une version complète : un `--apply` remplace toutes les anciennes références.
Aucune réparation de données BAN, mise à jour partielle d’une commune ou écriture HTTP.

## Préparer et lancer

Versions requises dans le [package.json racine](../../package.json). Préparer le client
Prisma et les dépendances du projet sans importer de données personnelles/de production.
La destination doit être une base PostGIS dédiée, avec `0012_postal_reference` appliquée.
Ne jamais lancer les tests ou les exemples sur une base existante/restaurée/de production.

Le rôle d’alimentation doit avoir CONNECT/TEMP sur cette base, USAGE sur `postal`,
SELECT/INSERT/DELETE sur ses deux tables et USAGE/SELECT sur leurs séquences.
Il n’a besoin d’aucun UPDATE postal ni droit d’écriture sur les objets BAN.
La consultation HTTP peut utiliser un rôle de lecture distinct. Aucun droit n’est accordé
automatiquement par la commande ; aucun token HTTP n’est requis pour cet import local.

Dans un terminal à la racine du dépôt, utilisez les chemins absolus ci-dessous.
pnpm lance la commande d’import depuis le répertoire du service.

```sh
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/postal-code build

# Remplacer l’URL, les chemins et le nom par ceux de l’environnement de test dédié.
# Sans --apply : validation complète et rapport, sans modification des tables consultées.
PG_URL='<URL PostgreSQL du rôle d’alimentation sur la base de test>' \
pnpm --filter @ban/postal-code run import:references \
  --datanova "$PWD/apps/postal-code/fixtures/datanova.fictional.csv" \
  --areas "$PWD/apps/postal-code/fixtures/areas.fictional.geojson" \
  --source-srid 4326 \
  --expect-database ban_postal_test
```

Ces exemples embarqués sont entièrement fictifs (deux communes), en WGS84.
Avant de publier, contrôlez la base, les comptes et les empreintes des fichiers. Le rapport
ne liste pas les suppressions. Si les fichiers ne couvrent que deux communes sur cent,
les 98 autres disparaîtront du référentiel postal. Conservez les sources de la version
précédente. Après validation, ajoutez `--apply` uniquement sur la base de test dédiée.
La commande relit les fichiers, la simulation ne les fige pas.

`--source-srid` accepte
2154 (Lambert-93) ou 4326 (WGS84 longitude/latitude). `--delimiter` accepte `;` (défaut)
ou `,`. Toute option inconnue/dupliquée est refusée ; `--help` ne demande ni base ni fichiers.
Le nom attendu doit correspondre à `PG_URL` et au serveur, comme l’utilisateur explicite
de l’URL. Ces identifiants et l’URI ne sont pas affichés dans les rapports/erreurs.

Pour une connexion par socket Unix, spécifiez aussi le rôle, par exemple
`postgresql:///postal_test?host=/var/run/postgresql&user=postal_test`.
Une interruption pendant l’attente de connexion, la vérification d’identité ou
la simulation retourne 130 (SIGINT) ou 143 (SIGTERM). Une connexion tardive est
libérée sans écriture. Le délai de connexion par défaut est de cinq secondes.
La vérification d’identité dispose ensuite de cinq secondes. Si elle expire,
la commande ferme la connexion et retourne le code 1 avant toute transaction.

## Formats

- CSV UTF-8 : en-têtes `code_commune_insee`, `code_postal`, `libelle_d_acheminement` ;
  casse/accents des noms acceptés, BOM et guillemets CSV gérés, colonnes supplémentaires
  ignorées. Espaces externes retirés, COG en majuscules, codes gardés comme chaînes.
- GeoJSON UTF-8 : `FeatureCollection` non vide, Features avec propriétés textuelles `cp`
  et `insee_com`, géométries Polygon/MultiPolygon 2D à anneaux fermés. Projection source
  obligatoire ; CRS déclaré sur la collection, une Feature ou sa géométrie contrôlé.
  Seules les métadonnées nommées EPSG:2154/4326, leurs URN et CRS84 sont reconnues.
- Les libellés doivent être non vides, ≤512 points de code Unicode, sans caractère de contrôle ni Unicode isolé
  invalide. Une contradiction pour le même couple commune/code bloque l’import ; les
  doublons CSV identiques sont regroupés. Chaque contour doit correspondre à un code CSV.

Lecture progressive avec ralentissement par PostgreSQL ; une seule Feature assemblée.
Limites : 8 Go/fichier, 1 Mo/ligne CSV, 1 million de caractères/valeur JSON, profondeur JSON 32, coût d’assemblage
borné à 32 Mo/Feature, géométrie encodée ≤16 Mo/1 million de points, 2 millions de lignes
CSV/Features au total. Lecteurs : `csv-parse` et `stream-json`, versions dans le manifeste et le lockfile.

Fichiers réguliers, distincts et bornés uniquement ; liens symboliques refusés.
Ils sont lus par les descripteurs ouverts une fois ; tout changement pendant la lecture
est rejeté. Aucun contenu, chemin ou identifiant métier n’est écrit dans les rapports.

## Publication et rapport

Codes et contours sont préparés en tables temporaires propres à la connexion, puis
validés ensemble par PostGIS. En simulation : rollback, aucun DML sur les tables réelles.
En application : publication sérialisée entre imports, remplacement transactionnel unique,
sans TRUNCATE ; les lectures voient une ancienne ou nouvelle version complète.
Le rejeu ne cumule pas les lignes. Les identifiants/timestamps techniques peuvent changer.

La validation ne prouve pas la couverture géographique/exhaustivité nationale des fichiers.
Les lignes non présentes dans le nouveau jeu disparaissent au remplacement complet.
Un échec avant COMMIT préserve l’ancienne version. Si la confirmation du COMMIT est perdue,
la connexion est écartée du pool et le résultat reste indéterminé. Vérifier la destination
avant toute nouvelle opération.

Le rapport JSON contient `applied`, `communes`, `codes`, `areas`, puis les comptes d’entrée,
tailles et SHA-256 des deux sources. Une simulation réussie n’annonce pas une publication.
Codes de sortie : 0 succès/aide ; 1 stockage/nettoyage ; 2 paramètres/fichiers invalides ;
3 publication indéterminée ; 130/143 interruption SIGINT/SIGTERM. L’incertitude du
COMMIT reste prioritaire ; interruption/nettoyage sont alors des indications secondaires.

## Tester sans référentiel réel

`pnpm --filter @ban/postal-code test` : unités sans service, fichiers fictifs temporaires.
`pnpm --filter @ban/postal-code test:postgres` : image PostGIS déjà locale, conteneur/base/
rôles/ports/tmpfs propres, identité vérifiée avant écritures et nettoyage par ID.
Le parcours transversal couvre simulation, application, droits restreints, rollback,
rejeu, concurrence, lecture pendant publication et commandes réelles. Aucun import réel
ni accès à une base existante n’est effectué.
