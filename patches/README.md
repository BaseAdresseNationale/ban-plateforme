# Correctif de normalisation AFNOR

`@nivalis/normadresse` reste verrouillé en version 2.0.1. Son fichier JavaScript
publié utilise `import.meta.dir`, propre à Bun, pour trouver les règles CSV.
Le patch emploie `fileURLToPath(import.meta.url)` et `path.dirname`, compatibles
avec Node.js 24. Les règles et l'algorithme de normalisation restent inchangés.

Le test des métadonnées de l'exporteur couvre un libellé long nécessitant ces règles.
Lors d'une mise à niveau explicite de la bibliothèque, vérifier ce cas avant de
retirer le patch et son entrée `patchedDependencies`.
