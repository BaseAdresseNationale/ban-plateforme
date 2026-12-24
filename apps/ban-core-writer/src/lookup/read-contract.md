# Lecture Mongo lookup V1

Les trois noms de collections de lecture et les types consommés par le writer et l’API sont dans
`@ban/shared-lib`, module `lookup-contract.ts`. Aucun code de préparation du writer
n’est importé par l’API. Tous les objets de `lookupDocuments` ont `schemaVersion: 1`
et un `payload` JSON entier : commune et voies, voie/lieu-dit et numéros, ou adresse
avec voie et commune. Les sous-objets appartiennent à cette même version.

## Lecture

1. `lookupAliases.find({alias: id})` donne les candidats versionnés (`districtId`,
   `versionId`, `documentId`, `kind`). Les alias sont les UUID BAN, les identifiants
   legacy explicitement dépréciés et le code commune pour la commune.
2. Pour chaque commune candidate, lire `lookupManifests.findOne({_id: districtId})`.
   Seul l’alias dont `versionId` correspond au manifeste courant est visible.
3. Si la recherche ne retourne aucun alias, répondre 404. Si elle en retourne
   mais qu’aucun n’est actif, la bascule a pu intervenir après cette recherche.
   Reprendre depuis l’étape 1, avec trois lectures au total avant de répondre 404.
   Si plusieurs objets sont actifs pour le même alias, répondre 503 sans en
   sélectionner un arbitrairement. Lors d’un transfert, l’ambiguïté peut durer
   entre les deux bascules communales. Après activation de la destination,
   le writer [republie l’origine sans l’objet transféré](publication.md#transferts-entre-communes).
4. Lire `lookupDocuments.findOne({_id: documentId, versionId})`. Vérifier version,
   commune, genre, `schemaVersion: 1` et structure complète du payload avant retour.
5. Si un document a été nettoyé après la lecture du manifeste, reprendre TOUTE la
   lecture alias/manifeste/document, avec trois lectures au total, puis 503. Ne jamais composer
   une réponse avec des fragments d’une autre version. Un payload entier d’une
   ancienne version encore retenue reste une lecture cohérente acceptable.

Le writer prépare d’abord tous les documents et alias, vérifie les tailles BSON,
puis change un seul manifeste communal. Aucune lecture des anciennes collections
`addresses`, `commonToponyms`, `districts`, de PostgreSQL, d’un référentiel externe
ou d’un calcul de statistiques/géographie n’est nécessaire dans l’API.

## Ordre et reprise

Le rang monotone est `(rang canonique du dépôt, nombre de retraits, révision administrative)`.
Le compteur de retraits ne concerne que la source courante et repart avec la BAL suivante.
La révision administrative ne peut jamais diminuer.
Le writer transmet le rang durable avec `bal.lookup.accepted`. Une relivraison
tardive garde ce rang et ne peut pas remplacer une publication de rang supérieur.
Le même identifiant avec un contenu ou un rang modifié est refusé.
Un refresh conserve la génération BAL et ne remplace le manifeste que si sa version
source est encore active ; sinon il repart de la nouvelle source active.
Un refresh d’une ancienne BAL ne peut donc pas bloquer une BAL nouvelle.

Les versions sont immuables ; les états de préparation et les demandes sont séparés
des payloads. Nettoyage seulement des versions terminales strictement dépassées,
jamais de la version active ni d’une préparation avec bail actif. Une préparation
expirée strictement dépassée peut être terminalisée puis purgée ; les tombstones
sont rebalayés pour les upserts retardés. Voir [la procédure](publication.md). Les documents dépassés
ne peuvent plus être republiés grâce au rang du manifeste et au journal des demandes.


## Représentations et géographie

La référence est le code BAN/ID-Fix `origin/master` `a47346170d4a5a8a80fd26178e696e691569df37`,
notamment `getPopulatedCommune`, `getPopulatedVoie`, `getPopulatedNumero`, les helpers
`format-to-legacy-helpers.js` et les requêtes de préparation SQL. Le client ID-Fix
`a829d6e1805de2c536895c010a7ec3f71e7ac337` regroupe par UUID et accumule les positions.

- Commune : `type: commune`, `id` code communal reçu, `banId`, nom BAL, contexte
  administratif, compteurs par objets uniques et voies résumées.
- Voie/lieu-dit : `id` legacy déprécié, `type: voie|lieu-dit`, commune peuplée et
  numéros projetés selon le genre. Les lieux-dits conservent la sélection historique
  par libellé complémentaire ; aucune nouvelle règle d’identité n’est introduite.
- Adresse : `type: numero`, `id` legacy déprécié, `banId`, positions, parcelles selon la métadonnée source effective,
  codes/libellés postaux déjà enrichis, voie et commune peuplées. `codeCommune` et
  `idVoie` de premier niveau sont omis, comme dans la sérialisation historique.
  `adressesOriginales` reste présent ; ses dates techniques sont fixées à la date
  de préparation réservée afin de rendre le rejeu déterministe.

La première position d’un objet est principale ; les autres restent dans positions.
Les scalaires certification/date de mise à jour suivent la dernière ligne, comme
ID-Fix. Un suffixe ou complément vide conserve la valeur précédente ; les métadonnées
source non vides remplacent le bloc précédent, sans union nouvelle des parcelles. Une date technique ne remplace jamais une date métier. Les libellés embellis
sont réutilisés ; aucun appel externe dans le writer ou l’API.

Les champs `ban_enrich_old_district_code` et `ban_enrich_old_district_name` sont
contrôlés au merger et à la préparation : toute valeur non nulle doit être une chaîne.
L’absence, `null` ou une chaîne vide valent absence de résultat ; seule une paire
code/nom complète et non vide expose `codeAncienneCommune` et `nomAncienneCommune`.

Projection légale : `@etalab/project-legal` **0.6.0**, `proj4` **2.8.1**, versions
historiques vérifiées dans `yarn.lock` du dépôt historique et déclarées explicitement.
Tuiles : `@mapbox/tilebelt` **1.0.2**, zooms adresse 12–14 et voisin du bord d’étendue
4096 comme dans le code historique. Les voies de lookup n’exposent pas ces tuiles
ni x/y dans leur projection ; l’adresse les conserve. Coordonnées zéro valides.
Le centroid voie utilise les premières positions des adresses uniques.
Les bbox reproduisent enveloppe, buffer carré/mitre Lambert93 puis WGS84 (adresse
10 m, voie avec adresses 50 m, toponyme isolé 100 m), arrondies à quatre décimales.

Divergences documentées : la bbox communale couvre la première position de chaque
adresse et la dernière position explicite de chaque toponyme encore publié.
Sans position, elle reste absente. Elle ne suit pas la limite communale,
car les contours officiels ne sont pas téléchargés ; `analyseAdressage` n’est pas
calculé sans son jeu externe de locaux. Aucun FANTOIR n’est recherché ici. Les
statuts postaux absents/ambigus sont conservés sans code inventé ; les codes multiples
résolus sont joints par `|` pour les adresses V1. La liste communale vient uniquement
de `admin.context.postalCodes`, ou `[]` si elle est absente, comme dans le chemin historique. Le stockage privé garde les tableaux et libellés
associés reçus des enrichisseurs.


## Vérification de la préparation sans services

Recette terminal exécutée le 5 décembre 2026 sous Node.js 24.11.1/pnpm 10.12.4.

Dans un terminal à la racine du worktree, Node.js 24+ et pnpm 10.12.4, après
installation figée et compilation des packages, exécuter ce bloc. Le fichier
`fixture.ts` contient uniquement les données fictives de cette recette et des tests ;
il n’appelle aucun service et ne charge aucun `.env`.

```sh
# Préparation des trois représentations depuis la BAL fictive fournie
node --import tsx --input-type=module <<'JS'
import { prepareLookupDocuments } from './apps/ban-core-writer/src/lookup/documents.ts'
import { fixtureAdmin, fixtureBal } from './apps/ban-core-writer/src/lookup/test-support/fixture.ts'
const documents = prepareLookupDocuments(fixtureBal(), fixtureAdmin, new Date('2026-01-04T00:00:00Z'))
console.table(documents.map(({kind, banId, payload}) => ({kind, banId, id: payload.id})))
console.log('Numéros uniques :', documents.find(item => item.kind === 'district').payload.nbNumeros)
JS
```

Attendre trois lignes (`address`, `toponym`, `district`) et `Numéros uniques : 1`.
Cette étape prépare des objets en mémoire, sans publication Mongo. La publication
réelle et sa recette dédiée sont décrites dans le [README](../../README.md).
Aucun fichier de données ni processus persistant n’est créé, aucun nettoyage requis.


### Provenance des originaux et des dates

`adressesOriginales` reste présent, mais contient désormais l’objet préparé par le
helper du writer. L’historique y plaçait l’objet issu de sa projection SQL enrichie,
avec ses propres `updateDate`, `bbox` et métadonnées. Les champs internes ne sont donc
pas promis identiques. Les dates métier disponibles restent dans les champs métier ;
`lastRecordDate` et `composedAt` sont des dates techniques de préparation réservées,
jamais des substituts à l’ancienne date de mise à jour métier.

Le code communal est conservé tel que reçu dans `payload.id` et `codeCommune` pour
une commune. Son identifiant legacy déprécié reste distinct : par exemple, pour le
code fictif `2A999`, les alias UUID, `2a999` (legacy D2) et `2A999` (code) désignent
le même document. Pour les voies et adresses, `payload.id` est l’identifiant legacy.
