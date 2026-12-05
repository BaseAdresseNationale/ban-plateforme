# ban-core-writer

Le writer conserve son traitement PostgreSQL/Mongo canonique et dispose d’un worker lookup
V1 distinct. Celui-ci prépare les représentations complètes des communes, voies/lieux-dits et
adresses dans Mongo, puis rend visible une version entière par commune. Il réutilise les
résultats postaux, administratifs et identifiants legacy dépréciés ; aucun référentiel externe
ni fonction recovery/internal n’intervient dans ce nouveau parcours.

## Démarrage

Prérequis : Node.js/pnpm des manifestes, packages construits, Mongo 6 et RabbitMQ 3.13 dédiés.
Le worker lookup seul ne nécessite pas PostgreSQL. Dans un terminal à la racine du worktree :

```sh
# Installation figée et construction des packages partagés
pnpm install --frozen-lockfile
pnpm --filter './packages/*' build
# Démarrage du worker lookup sur les destinations explicitement configurées
pnpm --filter @ban/ban-core-writer lookup:worker
```

Variables obligatoires du worker : `MONGO_HOST`, `MONGO_PORT`, `MONGO_DB`, `RABBITMQ_HOST`,
`RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`. `RABBITMQ_VHOST` vaut `/` par défaut.
Le couple facultatif `MONGO_USER`/`MONGO_PASSWORD` sélectionne la connexion SRV/TLS existante.
Aucun `.env` n’est chargé par ce worker ; les valeurs viennent de l’environnement du processus.
Aucun token HTTP n’est requis. Les secrets ne doivent pas apparaître dans les commandes archivées.

Pour le démarrage canonique existant, générer Prisma et construire le writer ; ce chemin utilise
également `PG_URL` et `PG_*`, et conserve son chargement historique de configuration. L’activation
explicite `LOOKUP_ENABLED=1 node apps/ban-core-writer/dist/index.js` démarre le worker lookup sur
le même Mongo et un broker distinct. Choisir ce mode OU le worker séparé. Le chemin canonique
acquitte désormais uniquement après persistance réussie ; ses pannes restent réessayables.

Le workflow complet demande les cinq workers : beautifier, target-key, old-district, postal-code,
ban-district-admin, ainsi que parser/orchestrator/merger. Les lanceurs globaux historiques
n’activent pas tous ces workers : notamment, lancer `pnpm --filter @ban/postal-code worker`
et le worker administratif selon leurs README. Un service HTTP postal seul ne produit aucune
contribution BAL. La stack complète avec les workers hérités utilise le vhost `/` selon
leurs configurations ; les tests injectés utilisent un vhost jetable dédié. Les UUID BAN sont requis pour la publication lookup ; l’ancien fallback du
writer canonique reste distinct. Aucune route BAL ni export FULL/DIFF v0.4 n’est modifié.

## Publication et reprise

Voir [les invariants](src/lookup/publication.md) et le [contrat de lecture](src/lookup/read-contract.md).
`ban.lookup-writer` reçoit `bal.ready`. La file indépendante
`ban.lookup-writer.administrative` reçoit `district.administrative-context.updated`, actualise le
cache dédié `administrativeContexts` puis reconstruit la commune active, y compris les contextes
imbriqués des originaux. Elle ne concurrence pas `ban.writer-administrative-context`, utilisée
par le writer canonique. Les deux files lookup ont chacune `.retry` et `.dead-letter`.

Chaque reprise technique passe par une file TTL de 30 secondes ; après trois reprises, le
message est conservé en quarantaine. Publication persistante, confirmée et mandatory avant ACK.
Si la publication de reprise échoue, l’original est NACK/requeue. Les doublons sont possibles.
Après correction de la cause, republier le corps original dans la file exacte d’entrée, avec
le même identifiant et les mêmes lignes/métadonnées ; ne pas fabriquer un nouvel identifiant
pour contourner un conflit. Les enveloppes de quarantaine indiquent le corps original et la cause
sûre. Vérifier également l’état du merger : `published` signifie publication de `bal.ready`,
pas visibilité Mongo. La visibilité lookup est donnée uniquement par `lookupManifests`.

## Recette humaine

Parcours **exécuté le 5 décembre 2026**, Node.js 24.11.1/pnpm 10.12.4, Mongo 6 local jetable.
Aucune base préexistante, aucun `.env`, aucun référentiel téléchargé. Installer préalablement
l’image logicielle `mongo:6` dans Docker local ; le parcours utilise `--pull=never` et refuse un
daemon distant. Dans un terminal à la racine du worktree, après construction des packages :

```sh
# Publication et inspection d’une BAL entièrement fictive dans un nouveau Mongo isolé
pnpm exec tsx scripts/lookup-v1/review.mts
```

Attendre trois documents (`address`, `toponym`, `district`), un rejeu sans nouvelle génération,
le refus d’un même identifiant avec contenu modifié et la conservation de la version précédente.
L’actualisation administrative doit afficher révision `2` et population `43`. Le script utilise
les mêmes préparation et publication que le worker ; les contributions enrichies sont ici des
fixtures explicites. Il crée automatiquement un journal `working/lookup-writer-*.resources.json`,
puis ferme son client et supprime uniquement son conteneur identifié/labellisé, sans volume.
En cas d’arrêt brutal, consulter ce journal et vérifier ID, nom et label avant tout retrait manuel.
Cette recette n’exerce ni PostgreSQL, ni les enrichisseurs réels, ni HTTP. La qualification
du parcours complet doit aussi couvrir ces composants et la lecture HTTP du lookup.
La préparation sans services est décrite dans le contrat de lecture.

## Tests automatisés

Dans un terminal à la racine du worktree, après construction des packages :

```sh
# Unités sans réseau ni configuration à l’import
pnpm --filter @ban/ban-core-writer test
# Publication, concurrence, reprises et nettoyage sur Mongo jetable
RUN_LOOKUP_MONGO_TESTS=1 pnpm exec vitest run apps/ban-core-writer/src/lookup/mongo-store.test.ts
# Worker réellement raccordé à Mongo et RabbitMQ jetables
RUN_LOOKUP_WORKER_TESTS=1 pnpm exec vitest run apps/ban-core-writer/src/lookup/worker.test.ts
# Persistance des cinq contributions, redémarrage du merger et publication complète
RUN_LOOKUP_WORKFLOW_TESTS=1 pnpm test:lookup:workflow
```

Les intégrations nécessitent les images locales `mongo:6` et `rabbitmq:3.13-management` et ne
s’activent jamais par défaut. Elles vérifient destinations, identités des ressources, ports
loopback et nettoyage. Le test transversal vérifie un raccord qui ne peut être démontré par
les unités d’un seul service. Les validations précises de livraison sont dans la PR.

## Interprétation de la sentinelle BAL

La comparaison du numéro à la sentinelle `99999` utilise explicitement la base
16 pour un préfixe hexadécimal `0x` ou `0X`, et la base 10 sinon, après les
éventuels espaces et signe. Elle conserve ainsi le comportement historique
de `parseInt` sans base, y compris les suffixes non numériques ignorés.
Ce choix préserve la sélection des objets et des écritures ; il ne constitue
pas une validation des formats
de numéros acceptables, qui relève d’un changement distinct.

La commande `test:prisma` charge une configuration locale et interroge PostgreSQL.
Elle reste une intégration explicite réservée à une base jetable dédiée.
