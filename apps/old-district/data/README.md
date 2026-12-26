Télécharger le fichier `gazetteer.sqlite` [ici](https://adresse.data.gouv.fr/data/db/gazetteer/2024) et le placer dans un dossier `/data` à la racine du service.

Les lanceurs Docker utilisent `apps/old-district/data/gazetteer.sqlite` sur l’hôte
et le montent en lecture seule dans `/app/data/gazetteer.sqlite`. Vérifier les
droits de lecture et la présence de la table `keyv` avant tout démarrage.
Le fichier reste externe à l’image.

## Pilote SQLite

Le Dockerfile reçoit la version exacte de Node.js depuis `.nvmrc` via
l’argument `NODE_VERSION`. Après `pnpm deploy --prod --legacy`, il recompile le
pilote avec les sources verrouillées pour Alpine. Le module binaire de la machine
de compilation peut être incompatible avec l’image. Une vérification charge le
pilote avant de construire l’image finale sans les outils de compilation.

Le Gazetteer lit la table historique `keyv` et ses valeurs JSON. Les versions de
SQLite, de node-gyp et de tar sont coordonnées dans `pnpm-workspace.yaml` : le
pilote asynchrone SQLite 6 utilise node-gyp 13 et tar 8 avec Node.js 26.

Le [correctif d'extraction](../../../patches/sqlite3@6.0.1.patch) remplace l'ancienne
option `sync` par `extractSync`. L'archive doit être complètement extraite avant
le retrait du fichier `VERSION`, dont le nom peut masquer l'en-tête C++ `version`
sur les systèmes de fichiers insensibles à la casse. pnpm applique ce correctif
pendant l'installation et refuse un correctif qui ne s'applique plus.

## Vérifier l'installation et le format des données

Terminal Bash, depuis la racine du dépôt, avec Node.js et pnpm aux versions du
manifeste. Les tests utilisent uniquement des bases temporaires synthétiques,
créées puis supprimées automatiquement. Ils vérifient les recherches avec et sans
cache, les erreurs, l'empreinte du fichier avant/après lecture et l'extraction
synchrone des sources SQLite.

```sh
# Vérification du contrat Gazetteer et du pilote natif
pnpm --filter @ban/old-district exec vitest run src/gazetteer.test.ts
```

Pour qualifier aussi la compilation native, installer Python 3 et les outils C++
de la plateforme : Xcode Command Line Tools sur macOS, compilateur et make sur
Linux. Une connexion HTTPS est nécessaire pour les en-têtes Node.js.

```sh
# Compilation réelle ; création automatique du cache d'en-têtes dans working/
npm_config_build_from_source=true \
  npm_config_devdir="$PWD/working/sqlite-headers" \
  npm_config_jobs=2 pnpm rebuild sqlite3
# Vérification du module compilé et du cas d'erreur sur les données synthétiques
pnpm --filter @ban/old-district exec vitest run src/gazetteer.test.ts
```

Résultats attendus : compilation réussie, quatre tests réussis, et aucune
modification de la base synthétique lors des lectures. Le scénario de données
corrompues doit produire une erreur, sans être présenté comme une recherche vide.
Le dossier `working/sqlite-headers` créé pour cet essai peut ensuite être supprimé.
Lors d'une évolution des dépendances, vérifier le correctif et régénérer le
lockfile avant de refaire ces contrôles.
