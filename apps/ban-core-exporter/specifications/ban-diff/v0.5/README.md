# Contrat FULL/DIFF v0.5

Cette arborescence versionne les artefacts de conformité du générateur
`@ban/ban-core-exporter` pour la version 0.5 du contrat des exports FULL et DIFF.

Le format de publication est `ban-standard`. Les descriptions des schémas
proposent des équivalents français inspirés du Standard Adresse CNIG.
Voir les [correspondances du modèle](./analyse/CORRESPONDANCES_STANDARD_ADRESSE.md).

<<<<<<< HEAD:apps/ban-core-exporter/specifications/ban-diff/v0.4/README.md
Les schémas et fixtures de ce dossier définissent le contrat et permettent de
valider ses exemples indépendamment des services. L’implémentation du générateur
et ses tests se trouvent dans [`src/export`](../../../src/export).
=======
La Step 18.G.1 met à jour ensemble le contrat, le générateur et les projections
de signalements sur la branche `codex/export-formats-v0.5`. Les formats initiaux
des Steps 10 et 11 ont déjà été fusionnés ; aucune branche distincte de contrat
0.5 n'est nécessaire. Le [guide de relecture](../../../../../STACK_REVIEW.md)
présente les composants et les contrôles de cette évolution.
>>>>>>> f80f3981 (feat(exports): Step 18.G.1 publier les contrats et exemples en version 0.5):apps/ban-core-exporter/specifications/ban-diff/v0.5/README.md

La source normative est
[`specifications/SPECIFICATION_BAN_DIFF_V0.5.md`](./specifications/SPECIFICATION_BAN_DIFF_V0.5.md).
Les schémas JSON et les fixtures servent à automatiser sa vérification. La matrice
de décision apporte du contexte, mais ne prévaut pas sur la spécification ni sur les
schémas publics.

Le script `scripts/validate-ban-ndjson.mjs` complète la validation JSON Schema avec
les règles portant sur l'ensemble d'un flux NDJSON. Les fichiers sous
`fixtures/invalid/` doivent systématiquement être rejetés.

Le prompt de mission livré avec l'archive n'est pas versionné ici : il décrit une
instruction de travail, et non le contrat public de l'application.
