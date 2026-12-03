Le fichier `gazetteer.sqlite` est un référentiel externe, exclu de Git.

Depuis la racine du dépôt, utiliser `pnpm --filter @ban/old-district gazetteer:setup`
pour préparer les données, ou `gazetteer:check` pour vérifier une base déjà fournie.

L'installation manuelle reste possible : télécharger le
[fichier du millésime 2024](https://adresse.data.gouv.fr/data/db/gazetteer/2024/gazetteer.sqlite)
et le placer ici, ou configurer `GAZETTEER_DB_PATH`.

Voir le [guide du service](../README.md) pour les politiques de téléchargement,
la configuration CI, les volumes et la validation.

## Pilote SQLite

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
