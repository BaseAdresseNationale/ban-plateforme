# JSON Schemas BAN v0.4

Les fichiers livrables sont :

- `ban-standard-full-v0.4.schema.json` : chaque ligne d'un flux FULL ;
- `ban-standard-diff-v0.4.schema.json` : chaque ligne d'un flux DIFF.

`ban-standard-definitions-v0.4.schema.json` contient les types partagés référencés par les deux schémas publics.

Les annotations standard `title` et `description` sont en anglais. Leur version
française figure dans `x-i18n.fr.title` et `x-i18n.fr.description`. `x-i18n` est
une convention documentaire du projet, pas un mot-clé standard JSON Schema.
Les clés et valeurs techniques du contrat ne sont pas traduites.

Chaque propriété, même lorsqu'elle utilise un `$ref`, porte une description
avec un équivalent français conseillé pour un profil inspiré du CNIG et une
correspondance conceptuelle avec le CNIG ou son caractère d'extension BAN.
La traduction française utilise les formulations « Équivalent conseillé pour
un Standard-FR-CNIG » et « Correspondance conceptuelle CNIG ».
Voir [la table documentaire](../analyse/CORRESPONDANCES_STANDARD_ADRESSE.md).

Le POC documentaire produit `/fr/` et `/en/` à partir de ces annotations. Une
traduction manquante bloque la génération. Un validateur AJV configuré en mode
strict doit déclarer `x-i18n` comme annotation autorisée ; les règles de validation
des données ne dépendent pas de cette annotation.

JSON Schema valide chaque ligne. Les contraintes de flux sont contrôlées par `scripts/validate-ban-ndjson.mjs` : position des bornes, période DIFF, cardinalité des états, UUID identique dans les deux états d'un `updated`, unicité par objet et exactitude des statistiques.

Les deux schémas publics appliquent les règles suivantes :

- Le numéro d'adresse (`number`) est facultatif, omis si absent,
  et doit être un entier ≥ 0 s'il est présent. `0` reste accepté pour les données
  historiques, mais ne devrait pas être fourni dans les nouvelles données ;
  il pourra être interdit dans une version ultérieure.
- Les coordonnées d'un toponyme (`coordinates`) sont obligatoires, avec `null`
  autorisé pour une position historique inconnue. Les positions d'adresse exigent
  un tableau renseigné, commençant par WGS84.
- `label` contient le libellé principal et sa langue ; `alternativeLabels` contient
  les autres. Une adresse sans libellé porte `label: null`.
- `data.meta` garde uniquement `source` et `insee`. Le `meta` de ligne contient
  une fois les enrichissements courants, dont interopérabilité et AFNOR.

Une représentation de coordonnées contient `system`, `systemName`, `x` et `y`.
Les bornes WGS84 et la correspondance identifiant/nom sont validées par les schémas.
Le validateur de flux contrôle aussi l'unicité des référentiels et la précision :
sept décimales en degrés, deux en mètres. Aucun arrondi ne modifie les valeurs stockées.
`integratedAt` reste la première intégration explicitement fournie, ou `null` si inconnue.
