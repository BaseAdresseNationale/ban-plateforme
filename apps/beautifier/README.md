# Beautifier

Le service `@ban/beautifier` harmonise les libellés et les suffixes des lignes
BAL. Il consomme `bal.enriched.ban-district-admin` et transmet sa contribution sur
`bal.enriched.beautifier`.

## Vérification manuelle du chargement

Terminal du dépôt, à la racine, avec les versions de Node.js et pnpm indiquées
dans les manifestes et les dépendances installées. La compilation crée ou
reconstruit les dossiers `dist` des deux composants.

```sh
# Compilation de la topologie RabbitMQ et du service
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/beautifier build

# Exécution du traitement compilé sur un libellé fictif
node --input-type=module -e '
  const { beautifyUppercased } = await import("./apps/beautifier/dist/string.js")
  console.log(beautifyUppercased("RUE DES TILLEULS"))
'
```

Le terminal affiche `Rue des Tilleuls`. Une erreur
`ERR_UNSUPPORTED_DIR_IMPORT` au chargement indique que Node.js tente encore de
résoudre un répertoire. Cette vérification appelle la logique compilée sans
ouvrir de connexion. Pour vérifier le démarrage du worker et sa contribution,
utiliser un broker jetable et le merger raccordé au flux BAL. Les dossiers
`dist` générés peuvent être supprimés à l’issue du contrôle.
