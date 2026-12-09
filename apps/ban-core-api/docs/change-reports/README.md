# Signalements BAN

Le système de signalements collecte, conserve et distribue des propositions sur les adresses,
toponymes et communes. Il ne contient aucun parcours de validation/rejet ni écriture
des propositions dans les objets BAN. Une proposition reste immuable ; son statut,
sa projection contre la BAN courante et sa révision peuvent évoluer.

Les imports CSV, JSON et NDJSON convergent vers le contrat `ReportSubmission` de
`@ban/shared-lib`. L'API impose la source issue du token ; l'auteur fourni est déclaratif.
Le token identifie une intégration, pas un utilisateur ProConnect. Les droits de lecture
et de contribution sont distincts. Aucun token réel n'est versionné.

Les trois tables `address_s`, `common_toponym_s`, `district_s` conservent les propositions,
leur état de référence à réception et les champs explicitement fournis. Le destinataire
est un UUID de commune distinct de la provenance. Les signalements de création peuvent
référencer d'autres propositions du même import sans appliquer ces créations à la BAN.

Les statuts des signalements sont `pending`, `obsolete` (demande satisfaite par l'état actif)
et `conflict` (référence incompatible). Aucun historique complet des signalements.
Une modification indépendante de l'objet BAN ne doit pas être écrasée par la projection.
L'identité `(source, référence externe)` reste stable lorsque le token est renouvelé.
Une retransmission identique ne crée pas de doublon ; une référence réutilisée avec un
contenu différent doit être signalée, sans remplacer la proposition initiale.

Le CSV reprend les conventions BAL 1.5 avec les alias BAL 1.4 nécessaires aux fixtures.
Nos règles spécifiques priment, puis les règles de digestion du wiki BAN : ordre des
positions conservé, première principale par défaut, dernière valeur pour les attributs
répétés acceptés historiquement, positions identiques conservées. Les marqueurs `#`
et colonnes absentes ne sont jamais interprétés comme des valeurs proposées.

Les exports dédiés utilisent `ban-change-reports` version 0.5. FULL représente un état
courant ; DIFF représente les écarts proposés face aux objets BAN actifs, pas une fenêtre
temporelle. Les métadonnées de statut permettent de retirer les propositions obsolètes
des vues de travail. Cadence prévue : FULL le premier lundi du mois, DIFF chaque lundi.
Les dates passées ne sont pas reconstructibles depuis les tables sans historique.

Les fixtures proviennent de la BAL Cocorico et du CSV de signalements corrigé fournis.
Les scénarios de test complémentaires sont fictifs.

Référence : [digestion BAL du wiki BAN](https://github.com/BaseAdresseNationale/ban-plateforme/wiki/5%E2%80%90-DRAFT-%23-Int%C3%A9gration-des-donn%C3%A9es-de-fichiers-BAL-v1.x-au-sein-de-la-BAN).
