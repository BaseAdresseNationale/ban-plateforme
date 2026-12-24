# Old district

Le service `@ban/old-district` enrichit les lignes BAL avec le nom et le code
de leur ancienne commune, quand le Gazetteer trouve une correspondance.
Il consomme `bal.enriched.ban-district-admin` et publie sur `bal.enriched.old-district`.

Le worker traite un dépôt à la fois et limite chaque lot à 16 recherches
Gazetteer simultanées. Entre les lots, il rend la main à la boucle événementielle
pour que les échanges RabbitMQ puissent avancer, y compris si le Gazetteer
répond depuis son cache. L’ordre des lignes et `__balRowIndex` sont conservés.

## Rôle dans la BAL

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Coordonnées"] --> B["old-district"] --> C["Réponse au merger"]
  classDef etape fill:#70d7b3,stroke:#287962,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  class B etape
  class A,C donnee
```

Quand le Gazetteer ne trouve pas d’ancienne commune, le service renvoie quand même la
ligne. Le `merger` peut ainsi distinguer une recherche sans résultat d’une réponse
manquante.

Le worker acquitte l’entrée après la confirmation du routage de sa contribution.
Si la recherche ou sa publication échoue, il conserve l’entrée dans
`ban.old-district.dead-letter`, avec l’en-tête `old-district-failure` indiquant
`lookup` ou `publication`. L’entrée est acquittée après confirmation de ce
transfert. Si le transfert est indisponible, la remise en file de l’entrée est
différée de 30 secondes. Une entrée en file d’échec reste disponible pour
diagnostic et reprise après résolution de la cause.

## Vérification manuelle

Prérequis de la recette de stack : dépendances du dépôt installées, [Gazetteer
public 2024](data/README.md) dans `apps/old-district/data`, RabbitMQ jetable sur
un port loopback dédié et merger configuré sur ce même broker. Utiliser les
variables `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER` et
`RABBITMQ_PASSWORD` du broker de recette.

Terminal du dépôt, à la racine.

```sh
# Compilation de la topologie RabbitMQ et du service
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/old-district build

# Démarrage du worker compilé depuis son dossier de données
(cd apps/old-district && node dist/index.js)
```

Dans le client RabbitMQ de recette, publier un message JSON de type
`application/json` sur `ban.pipeline`, avec la clé `bal.enriched.ban-district-admin` et le corps
suivant.

```json
{"id":"recette-fictive","rows":[{"__balRowIndex":0,"long":"2.5","lat":"48.5"},{"__balRowIndex":1}]}
```

Vérifier la réception d’une contribution contenant les deux lignes dans le même
ordre, puis l’acquittement de l’entrée. Pour le cas d’erreur, publier le même
message avec un nouvel identifiant fictif et remplacer `2.5` par `Infinity`.
Vérifier l’absence de contribution pour cet identifiant et la présence du
message dans `ban.old-district.dead-letter`, avec l’en-tête `lookup`.

Arrêter le worker, puis supprimer le broker et les volumes créés pour la
recette. La procédure conserve le référentiel public installé en lecture.
