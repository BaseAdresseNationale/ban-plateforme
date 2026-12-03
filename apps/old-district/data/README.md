Le fichier `gazetteer.sqlite` est un référentiel externe, exclu de Git.

Depuis la racine du dépôt, utiliser `pnpm --filter @ban/old-district gazetteer:setup`
pour préparer les données, ou `gazetteer:check` pour vérifier une base déjà fournie.

L'installation manuelle reste possible : télécharger le
[fichier du millésime 2024](https://adresse.data.gouv.fr/data/db/gazetteer/2024/gazetteer.sqlite)
et le placer ici, ou configurer `GAZETTEER_DB_PATH`.

Voir le [guide du service](../README.md) pour les politiques de téléchargement,
la configuration CI, les volumes et la validation.
