# Specification normative FULL et DIFF v0.5

## Portée et conventions

Cette specification définit les exports FULL et DIFF au format `ban-standard`. **DOIT** exprime une obligation. Un flux est du NDJSON UTF-8 : un objet JSON par ligne. `exportType: "full"` désigne un FULL et `exportType: "diff"` un DIFF.

- **FULL — export complet** : photographie des objets actifs à l'instant `at`, pour le périmètre sélectionné.
- **DIFF — export différentiel** : changements consolidés entre `from` inclus et `to` exclu : créations, mises à jour et désactivations. Il permet d'actualiser un état de départ compatible.

Les colonnes « Équivalent conseillé pour un Standard-FR-CNIG » proposent des noms de clés pour une représentation française inspirée du Standard Adresse CNIG. Chaque propriété des JSON Schema porte cet équivalent dans sa description, y compris lorsque les noms sont identiques. Les états, événements et valeurs métier suivent les règles BAN.

Les annotations standard `title` et `description` des schémas sont en anglais ;
leur traduction française est portée par `x-i18n.fr`. Cette annotation propre au
projet ne change aucune contrainte de validation ni aucune clé ou valeur du flux.
La présente spécification française reste normative ; sa traduction anglaise
dans le POC documentaire est informative.

Les [correspondances avec le Standard Adresse CNIG V1 du 28 octobre 2024](../analyse/CORRESPONDANCES_STANDARD_ADRESSE.md) expliquent les rapprochements conceptuels et les choix de représentation BAN : positions regroupées dans un tableau, certification booléenne, statuts, dates métier et extensions de flux.

`uuid` est un UUID canonique minuscule. `datetime` est RFC 3339 UTC. Un champ non applicable est absent ; `null` signifie « applicable mais inconnu » ; un tableau existant n'est jamais `null`.

## Flux

La première ligne est `{ "meta": { "note": "stream-start", ... } }` et la dernière est `{ "meta": { "note": "stream-end", ... } }`.

| Ouverture | Équivalent conseillé pour un Standard-FR-CNIG | Type | Règle |
| --- | --- | --- | --- |
| `meta.formatVersion` | `metadonnees.versionFormat` | string | `0.5` |
| `meta.exportType` | `metadonnees.typeExport` | string | `full` ou `diff` |
| `meta.format` | `metadonnees.format` | string | `ban-standard` uniquement |
| `meta.request.dataTypes` | `metadonnees.requete.typesDonnees` | string[] | Types sélectionnés |
| `meta.request.departments` | `metadonnees.requete.departements` | string[] | Départements sélectionnés |
| `meta.request.at` | `metadonnees.requete.a` | datetime | obligatoire pour un FULL |
| `meta.request.from`, `meta.request.to` | `metadonnees.requete.de`, `metadonnees.requete.a` | datetime | obligatoires pour un DIFF |
| `meta.request.addressIds`, `toponymIds`, `districtIds` | `metadonnees.requete.idsAdresses`, `idsOdonymes`, `idsCommunes` | uuid[] | facultatifs, appels internes uniquement |

### Demande, contenu et résultat

`request` est obligatoire et décrit la sélection **validée effectivement
utilisée**, valeurs par défaut comprises. Ce n'est ni un inventaire du contenu,
ni une copie brute des paramètres HTTP. Un identifiant demandé peut n'avoir aucun
résultat, notamment en DIFF. Les lignes métier constituent le contenu obtenu ;
les compteurs de clôture décrivent ce contenu, pas le nombre d'identifiants demandés.

Les routes HTTP FULL/DIFF actuelles permettent les départements, types et
dates, mais **n'exposent pas les filtres UUID**. Ces derniers restent disponibles
pour les appels internes à l'exporteur. Leur absence signifie qu'aucun filtre UUID
n'est appliqué ; ne pas y inclure de secrets ou de paramètres de connexion.
Les dates par défaut sont résolues avant l'export et leurs fractions de seconde
sont conservées. Les paramètres de sélection sont regroupés dans `meta.request`.
`meta.format` identifie le format du fichier et vaut `ban-standard` ; le format
est fixé par le service lors de la production du flux.

### Validation et limites de sélection

Chaque liste UUID accepte au maximum **1 000 entrées reçues** ; les trois listes
en acceptent **2 000 au total**, avant déduplication. Les UUID sont validés puis
normalisés en minuscules et dédupliqués. Dépassement ou UUID invalide entraîne
un refus explicite, jamais une troncature. Une liste UUID absente ou `null`
signifie aucun filtre ; une liste UUID fournie vide est refusée pour éviter un
élargissement implicite. Les dates sont validées avec jusqu'à six décimales,
normalisées UTC sans perte de microsecondes ; un DIFF exige `from < to`.

Les types appartiennent aux trois types du contrat (maximum trois entrées reçues),
les départements sont des codes de deux ou trois chiffres, ou `2A` / `2B`, avec
un maximum de 200 entrées reçues ; les doublons sont supprimés. La validité d'un
code ne garantit pas sa présence en base. Pour les appels internes, une liste
de départements vide signifie aucune restriction départementale ; HTTP exige
un département. La validation a lieu avant mise en file et avant exécution de
l'exporteur. Ces limites ne garantissent ni une faible cardinalité du résultat,
ni une durée SQL bornée. Aucun nouveau plafond global en octets n'est introduit.

Un DIFF couvre `[from, to)` : `from` est inclus et `to` exclu. La clôture porte uniquement `generatedAt` (`datetime`) et `stats`. En DIFF, chaque compteur de type porte `count`, `created`, `updated`, `disabled` ; `count` est leur somme.

Une structure installée sans données, un département/UUID absent ou une période
sans événement ne sont pas des erreurs : le flux contient son en-tête et sa
clôture, sans ligne métier, avec tous les compteurs des types sélectionnés à
zéro. L'ordre des clés JSON des statistiques n'a pas de signification. Une
structure/fonction absente ou incompatible doit au contraire faire échouer
l'export ; un artefact partiel sans clôture n'est jamais un succès vide. Une
requête invalide reste une erreur même si elle aurait sélectionné zéro objet.

## Enveloppes

Un FULL porte une ligne `{ "type": "address", "nodeKey": "ADDRESS:::uuid", "data": { ... } }`. `nodeKey` est facultatif, technique et non métier.

Un DIFF porte `{ "event": "updated", "type": "address", "data": [{...}, {...}] }`.

| Clé BAN | Équivalent conseillé pour un Standard-FR-CNIG | Type | Règle |
| --- | --- | --- | --- |
| `event` | `evenement` | string | `created`, `updated`, `disabled` |
| `type` | `type` | string | `district`, `toponym`, `address` ; équivalents français conseillés : `commune`, `odonyme`, `adresse` |
| `data` | `donnees` | object[] | 1 état pour created/disabled ; 2 états `[après, avant]` pour updated |

Un objet apparaît au plus une fois par DIFF. Les modifications intermédiaires sont consolidées : `data[0]` est le dernier état avant `to`; `data[1]` est l'état juste avant `from`. Les créations/mises à jour sont ordonnées district, toponyme, adresse ; les désactivations, adresse, toponyme, district.

### Création et statut final

`event` décrit le changement consolidé ; `status`
décrit l'état final. Un `created` DOIT porter un seul état après, dont le statut
peut être `active` **ou `disabled`**. Par exemple, un objet absent au début,
créé puis désactivé pendant la fenêtre est publié une seule fois comme
`created` avec `status: "disabled"`. Il n'est ni omis ni publié à nouveau
comme `disabled` dans ce même DIFF. Les compteurs le classent uniquement
dans `created`.

Un `disabled` décrit une transition actif → désactivé et porte un seul état
après désactivé. Un `updated` porte deux états du même objet, avec le même UUID,
après puis avant. Les références à une commune ou à un toponyme peuvent changer. Le statut
n'est pas déduit du seul nom d'événement ; une réactivation peut être une
mise à jour vers un état actif. Un objet désactivé inchangé ne doit pas être
réémis dans la période suivante ; une nouvelle modification peut le faire
réapparaître.

#### Application du DIFF et cohérence avec un FULL

Le FULL ne contient que les objets actifs. Pour les mêmes instant et périmètre,
la cohérence attendue concerne la **vue active** : appliquer le DIFF à l'état
de départ doit retrouver les objets actifs du FULL d'arrivée. Cette règle ne
garantit pas l'égalité d'un registre conservant aussi les objets désactivés.

Le consommateur d'une vue active DOIT examiner le statut final : un
`created` désactivé n'ajoute aucun objet actif. Un consommateur conservant les
traces désactivées peut enregistrer cet UUID et son état ; un FULL seul ne
fournit pas nécessairement ces traces. La non-réutilisation des UUID relève
de BAN, pas de la seule mémoire du consommateur.

Les références sont contrôlées dans le registre métier correspondant :
les références d'un objet actif doivent être résolues dans la vue active ;
une trace désactivée peut référencer un objet également désactivé, absent du
FULL actif. Ne pas rendre la réception d'une trace dépendante de la présence
de tous ses parents dans la seule vue active.

## Champs communs

| Clé BAN dans chaque état | Type | Règle |
| --- | --- | --- |
| `id` | uuid | Identifiant stable de l'objet |
| `label` | label/null | Premier libellé renseigné ; `null` autorisé uniquement pour une adresse sans libellé propre |
| `alternativeLabels` | label[] | Autres libellés, dans leur ordre d'origine ; `[]` si absents |
| `label.value`, `alternativeLabels[].value` | string | Valeur non vide |
| `label.isoCode`, `alternativeLabels[].isoCode` | string | ISO 639-3 minuscule |
| `status` | string | `active` ou `disabled` |
| `updatedAt` | datetime/null | Dernière modification fournie ; ne déclenche pas seule un DIFF |
| `integratedAt` | datetime/null | Première intégration explicitement fournie ; `null` si inconnue, sans repli sur une révision BAL |
| `meta.insee.cog` | string | Code INSEE associé à cet état métier |
| `meta.source` | string | Provenance associée à cet état ; règles de source inchangées |

Un `label` contient `value` et `isoCode`. Les entrées dont `value` est absent,
`null` ou vide sont omises avant de séparer le premier libellé des alternatives.
Aucune traduction, réorganisation ni déduplication n'est effectuée. Aucun libellé
d'adresse n'est fabriqué depuis son numéro ou le nom du toponyme. Une commune ou
un toponyme sans libellé renseigné provoque une erreur explicite. Ces règles
s'appliquent aux FULL, aux deux états d'un DIFF et aux projections des signalements.

## Métadonnées courantes de ligne

Chaque ligne objet porte un unique `meta`, à côté de `data`, en FULL comme en DIFF.
Ce bloc ne contient aucun avant/après. Seuls `source` et `insee` restent dans le
`meta` des états métier ; `interop` et les enrichissements ci-dessous appartiennent
au `meta` de ligne.

| Métadonnée | Objets | Type et règle |
| --- | --- | --- |
| `meta.labelAFNOR` | Tous | Normalisation du libellé principal courant ; `null` si absent |
| `meta.interop.balProvidedKey` | Tous | Clé BAL fournie, facultative |
| `meta.interop.banComputedKey` | Tous | Clé BAN calculée, facultative |
| `meta.interop.legacyCsvId` | Tous | Identifiant CSV historique, facultatif |
| `meta.cadastreParcelIds` | Adresse | Tableau des identifiants parcellaires fournis, vide si inconnus |
| `meta.postalRouting` | Adresse | Tableau de couples `{ postalCode, routingLabel }`, vide si inconnus |

`routingLabel` vaut `null` si le libellé d'acheminement du code concerné n'est pas
connu. Ne pas associer un libellé unique à plusieurs codes sans correspondance
explicite. `postalCodes` reste une donnée de chaque état métier ; les couples
courants peuvent donc différer des codes d'un état historique.

Les valeurs publiées sont lues dans les tables courantes, dans un snapshot de
lecture cohérent ouvert pendant la génération, sans sélection historique à `at`
ou `to`. La détection d'un changement d'enrichissement seul réutilise encore les
états SQL avant/après existants, tant que le stockage n'est pas séparé. Un export historique régénéré peut donc fournir
d'autres enrichissements. `labelAFNOR` peut correspondre à un libellé plus récent
que celui de `data`. La normalisation utilise les règles verrouillées dans le
dépôt, avec la longueur par défaut de 32 caractères et sans les tirets des clés
de ciblage. Une ligne courante absente produit des enrichissements inconnus,
sans reprise silencieuse de métadonnées historiques.

Cette politique de publication ne change pas l'historisation en base. Sa séparation
physique fera l'objet d'un chantier distinct ; aucune purge historique n'est incluse.

### Déclenchement d'un `updated`

La sélection SQL reste temporelle : les seules modifications intervenues dans
`[from,to)` sont candidates. La comparaison ignore `updatedAt` et la configuration
de commune, mais conserve les changements des enrichissements publiés, y compris
une clé calculée seule. Un tel événement porte une fois les métadonnées courantes ;
ses deux états métier peuvent être identiques. Les changements intermédiaires
revenus à la même valeur sont consolidés comme les autres changements.

Les coordonnées sont comparées après arrondi de publication pour éviter un DIFF
sans différence visible. `created` et `disabled` ne sont pas supprimés par cette
comparaison. Les compteurs portent seulement sur les lignes effectivement émises.
Une modification après `to` ne crée pas d'événement dans cette fenêtre, mais sa
valeur courante peut enrichir une ligne sélectionnée pour un autre changement.

## Coordonnées et référentiels

Une représentation de coordonnées est `{ system, systemName, x, y }` : identifiant
EPSG, nom usuel lisible, abscisse et ordonnée numériques. Le tableau commence
obligatoirement par WGS84 (`EPSG:4326`, longitude `x`, latitude `y`), puis contient
les projections fournies. Un référentiel apparaît au plus une fois par tableau.

Les degrés sont arrondis à sept décimales et les mètres à deux. Les zéros finaux
ne sont pas imposés aux nombres JSON. La précision stockée n'est pas modifiée.
Les coordonnées projetées proviennent des champs BAL `x` et `y` ; aucune conversion
depuis WGS84 ni coordonnée fictive n'est produite. Une paire incomplète ou un
référentiel non identifié reste une erreur explicite.

La convention BAL métropolitaine est `EPSG:2154` / `Lambert-93` ; celle de
Nouvelle-Calédonie est `EPSG:3163` / `RGNC91-93 / Lambert NC`. Un référentiel
explicitement fourni via `ban_enrich_coordinate_system` prime sur ces conventions,
notamment pour `EPSG:10314` / `RGNC15 / Lambert NC15`. Les autres conventions
BAL déjà employées par le validateur sont conservées : Antilles `EPSG:5490`,
Guyane `EPSG:2972`, Réunion `EPSG:2975`, Saint-Pierre-et-Miquelon `EPSG:4467`,
Mayotte `EPSG:4471`. En Polynésie, les coordonnées WGS84 sélectionnent la zone
RGPF 5S, 6S, 7S ou 8S ; à Wallis, la zone MOP78 connue est reconnue. Hors de ces
cas identifiés, un référentiel explicite est requis. Ces conventions d'entrée
s'appuient sur le [catalogue utilisé par le validateur BAL](https://github.com/etalab/project-legal/blob/master/projections.json) ;
elles ne constituent pas une mise à niveau vers la dernière réalisation légale.
Les références acceptées et leurs noms sont définis par le schéma `coordinate`.
Une réalisation géodésique n'est jamais mise à niveau par simple réétiquetage.

Les anciennes données ne disposant pas de projection stockée conservent uniquement
WGS84 à l'export. Le correctif d'ingestion préserve les projections lors des futurs
imports ; il ne restaure pas rétroactivement des coordonnées perdues.

## District / commune

Le district porte les champs communs et, lorsqu'ils sont connus,
`historicalDistrictID` et `historicalInseeCode`. `config` est interdit à la publication.

## Toponyme / odonyme

Le toponyme porte les champs communs, `districtID` et `coordinates` : tableau de
représentations ou `null` si sa position historique est inconnue. Ce champ reste
présent même à `null`. Il peut aussi porter les références historiques de commune.
Le champ de sortie `geometry` est remplacé par `coordinates` ; aucun objet GeoJSON
n'est détourné pour y introduire des coordonnées projetées.

## Adresse

| Clé | Règle |
| --- | --- |
| `districtID` | UUID de la commune |
| `mainToponymID` | UUID du toponyme principal, obligatoire |
| `secondaryToponymIDs` | Tableau d'UUID, vide si aucun |
| `number` | Facultatif ; entier supérieur ou égal à zéro, omis si absent |
| `suffix` | Facultatif ; non vide, omis si absent, null ou vide à la source |
| `certified` | Booléen de certification communale |
| `positions` | Tableau non vide ; première position principale |
| `positions[].type` | Type de position BAN, par exemple `entrance` |
| `positions[].coordinates` | Tableau de référentiels de cette position ; WGS84 obligatoire |
| `postalCodes` | Tableau de chaînes, vide si inconnu ; conservé dans chaque état |
| `historicalDistrictID`, `historicalInseeCode` | Références historiques facultatives |

Les représentations d'un même point restent dans sa position ; elles ne créent
pas de positions supplémentaires. Une position d'adresse ne peut avoir de
coordonnées nulles. Le numéro zéro est une tolérance historique, déconseillée pour
les nouvelles données ; les valeurs négatives et non entières sont interdites.

## Contraintes et fixtures

Les règles de vue active et de traces désactivées ci-dessus restent applicables.
Un FULL contient uniquement des objets actifs. Une fusion conserve les événements
existants et leur ordre de dépendances. Les clés de ciblage et la configuration
ne sont pas publiées.

Les fixtures comprennent un FULL fictif, les trois événements, deux DIFF successifs,
une fusion, une commune historique, une adresse sans numéro/suffixe, un toponyme
secondaire et une mise à jour des seules métadonnées. Le
[scénario administratif](../fixtures/administrative/README.md) reconstruit la vue
active et contrôle les références, les états, l'ordre et les compteurs. Une
qualification PostgreSQL dédiée vérifie les états historiques et les enrichissements
courants des trois types ainsi que leur projection dans les signalements.
