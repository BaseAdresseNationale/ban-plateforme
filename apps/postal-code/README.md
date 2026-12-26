# Service postal

Consultation HTTP et alimentation explicite des références postales.
Le service possède sa logique et ses accès SQL ; il réutilise le pool de `@ban/prisma-client`.
Contrat HTTP : [OpenAPI](openapi.yaml). Import : [procédure et formats](IMPORT.md).

## À quoi sert ce service ?

Un opérateur fournit un CSV qui associe les communes à leurs codes et libellés
d’acheminement et un GeoJSON qui dessine les zones postales. La commande d’import
les vérifie ensemble. La consultation interroge ensuite ce référentiel dans PostGIS.

Exemple fictif avec une commune desservie par les codes `96001` et `96002`.

| Recherche | Réponse |
|---|---|
| Commune seule | Les deux codes et les libellés associés |
| Point à l’intérieur de la seule zone 96001 | 96001, même si l’autre zone est proche |
| Point hors zone à 5 m de la seule zone 96002 | 96002 avec la tolérance par défaut |
| Frontière partagée entre deux codes | Ambiguïté (409) avec la tolérance par défaut |
| Aucune zone admissible | Aucun résultat (404) |
| Référence indisponible ou libellé absent pour un contour retenu | Erreur technique (503) |

La recherche teste d’abord l’intérieur strict des contours. Sans correspondance,
elle utilise la distance au sol sur le sphéroïde WGS84, en conservant le filtre INSEE.
`POSTAL_CODE_TOLERANCE_METERS` vaut **10 mètres** par défaut, seuil inclus. La distance calculée
est arrondie au micromètre pour éviter un écart de reprojection au seuil. Une valeur
décimale positive utilise un point. Zéro désactive la proximité et exclut le bord.
Une valeur vide, négative ou invalide empêche le démarrage.

## Qui fait quoi dans une BAL ?

Le **worker postal** est le processus de `postal-code` qui écoute RabbitMQ. Pour
chaque ligne, il recherche les codes et libellés, puis renvoie la BAL avec son résultat
postal. Il interroge directement PostgreSQL avec les mêmes règles que la consultation
HTTP. Le serveur HTTP peut rester éteint.

Le **merger** est le service distinct qui réunit les réponses des enrichisseurs.
Le **writer** reçoit ensuite le résultat réuni et prépare les données à enregistrer.

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Commune et position"] --> B["postal-code"] --> M["Résultat pour le merger"]
  G[("Zones dans PostGIS")] --> B
  G --> H["Consultation HTTP"]
  classDef calcul fill:#70d7b3,stroke:#287962,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  classDef stockage fill:#64c886,stroke:#297a4a,color:#141d2e
  class B calcul
  class A,M,H donnee
  class G stockage
```

Pour une commune qui a deux codes postaux, la position de l’adresse peut
permettre de choisir la bonne zone. Le code INSEE identifie la commune.

Le worker reçoit `bal.enriched.ban-district-admin` et publie `bal.enriched.postal-code`. Le merger attend
les cinq contributions avant de publier `bal.ready`.

Pour lancer le processus sur un environnement dédié, consultez le
[guide d’enrichissement](ENRICHMENT.md) puis utilisez depuis la racine
`pnpm --filter @ban/postal-code worker`.

Dans le répertoire de l’application compilée, `node dist/index.js` démarre
l’enrichissement, comme `pnpm dev` en développement. La consultation HTTP
se lance séparément avec `node dist/server.js` ou le script `server` ci-dessous.

## Lancer la consultation

Versions requises : [package.json racine](../../package.json), `engines` et `packageManager`.
Depuis la racine, dépendances et client Prisma préparés :

```sh
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/postal-code build
pnpm --filter @ban/postal-code server
```

Fournir `PG_URL` et `POSTAL_CODE_ADMIN_TOKEN` : jetons de 36 caractères sans espace,
séparés par des virgules ; le client envoie `Authorization: Token <jeton>`.
Réservez le jeton à ce processus HTTP. Les lanceurs de la plateforme transmettent
le fichier d’environnement commun aux autres services. Gardez donc la ligne du
[modèle](../../.env.example) commentée et injectez le secret au seul démarrage du serveur postal.
Avec un socket Unix, indiquez le dossier dans `PG_URL`, par exemple
`postgresql:///postal_test?host=/var/run/postgresql`. Pour les coordonnées HTTP,
utilisez une écriture décimale sans exposant, par exemple `0.0000001`.
Défauts : `POSTAL_CODE_HOST=127.0.0.1`, `POSTAL_CODE_PORT=0` (port libre affiché).
Le service local utilise HTTP ; une exposition différente reste une configuration explicite.
À la réception de SIGINT ou SIGTERM, le serveur coupe les connexions HTTP, puis ferme
le pool PostgreSQL. Si la fermeture échoue ou dépasse cinq secondes, le processus
se termine avec le code 1.

Une recherche par coordonnées peut parcourir tous les contours, notamment
sans commune si aucun contour ne contient le point. Chaque instance HTTP accepte
deux recherches par coordonnées simultanées. Les requêtes par code commune seul
restent possibles. L’attente d’une connexion et chaque instruction SQL de
consultation sont limitées chacune à cinq secondes. En cas de saturation ou
de dépassement, l’API répond `503`. Espacer les nouvelles tentatives.

La migration additive `0012_postal_reference` crée les tables vides et index, via le runner
Prisma du projet. Avant de lancer les migrations communes, même si le service postal
reste éteint, vérifiez la destination et la disponibilité de PostGIS dans le schéma
`public` ou le droit du rôle de migration de l’y installer. Un échec bloque les
migrations suivantes, dont celles nécessaires à l’écriture des dépôts.
Aucune migration ni alimentation au démarrage : sans références, la consultation répond `503`.

## Alimenter les références

```sh
pnpm --filter @ban/postal-code run import:references --help
```

> **Attention au remplacement intégral.** Les communes, codes et contours absents
> des nouveaux fichiers disparaissent du référentiel postal, même si la simulation
> réussit. Vérifiez la destination et la couverture avant de confirmer avec `--apply`.

Les deux fichiers locaux CSV/GeoJSON constituent un jeu complet. Simulation par défaut ;
`--apply` remplace les deux tables ensemble après validation, dans une transaction.
Projection source et base attendue obligatoires ; fichiers et destination contrôlés.
Le rôle d’import nécessite des droits PostgreSQL d’écriture propres au schéma postal ;
le token HTTP n’est pas utilisé. Détails dans [IMPORT.md](IMPORT.md).

## Vérifier

```sh
pnpm --filter @ban/postal-code test
pnpm --filter @ban/postal-code exec tsc --noEmit
pnpm --filter @ban/postal-code test:postgres
```

Unités/contrats sans services ni socket. La dernière commande active le parcours transversal
migration → import → PostGIS → HTTP/CLI réels : conteneur propre, image PostGIS déjà locale,
ports loopback libres, identité vérifiée, fixtures fictives et nettoyage par ID.
Aucune URL de base utilisateur utilisée par ce harnais ; détails dans son en-tête.

## Compatibilité et limites

L’enveloppe et `code_postal` sont conservés ; libellés appariés ajoutés. Paramètres query
uniquement, WGS84 réellement transformé en Lambert-93, absence/ambiguïté/erreurs explicites.
Pas de calcul géométrique propre au toponyme complet ni audit.
Aucun référentiel réel fourni, téléchargé ou chargé pendant les tests.

La consultation et l’alimentation utilisent du SQL paramétré via le pool Prisma,
des migrations Prisma et des tests isolés. Les limites fonctionnelles sont décrites ci-dessus.
