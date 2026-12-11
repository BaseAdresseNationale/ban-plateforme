# Relecture des formats FULL/DIFF et signalements 0.5

La Step 18.G.1 met à jour le contrat de sortie et son implémentation sur
`codex/export-formats-v0.5`. Les Steps 10 et 11, à l'origine des formats FULL
et DIFF, ont déjà été fusionnés. Le point de départ de ce chantier est
`99c4e1cf`, sur `codex/reports-18c5-exports` ; la cible d'une future PR doit
tenir compte de l'état de cette dépendance au moment de la publication.

La [spécification 0.5](apps/ban-core-exporter/specifications/ban-diff/v0.5/README.md)
est la référence courante. Les anciennes branches de contrat ne constituent plus
des étapes de livraison à rejouer. Les migrations SQL existantes restent inchangées.

## Ordre de relecture

1. `packages/shared-lib/src/coordinate-systems.ts` et ses tests : identifiants
   EPSG, noms usuels et conventions territoriales BAL, sans reprojection.
2. `apps/ban-core-writer/src/bal-geometry.ts`, son usage dans `helper.ts` et les
   schémas de `packages/api` : conservation des x/y natifs et des enrichissements.
   Le [guide du writer](apps/ban-core-writer/README.md) décrit le champ explicite
   `ban_enrich_coordinate_system` et les limites des données déjà stockées.
3. `patches/` : correctif pnpm de `@nivalis/normadresse@2.0.1`, compatible Node.js,
   sans modification des règles AFNOR. Il bénéficie également aux consommateurs
   existants beautifier et target-key.
4. `apps/ban-core-exporter/src/export/helpers/` : libellé principal et alternatives,
   coordonnées par référentiel, métadonnées courantes et comparaison DIFF.
5. Configurations SQL FULL/DIFF et `generate.ts` : lecture cohérente en transaction
   PostgreSQL `REPEATABLE READ READ ONLY`, stockage local/S3 et compteurs préservés.
6. `apps/ban-core-exporter/src/reports/` et `apps/bal-parser/src/reports/` : même
   représentation de sortie 0.5 pour les projections, soumissions originales
   réimportables et version 0.5 acceptée par le parser.
7. Schémas, fixtures, scénarios administratifs et guides bilingues : cohérence
   des exemples, des traductions et des contraintes de publication.

Les nettoyages de style sont séparés des changements fonctionnels. Le correctif
de synchronisation du test multipart de stockage conserve ses assertions et
n'ajoute aucun délai au comportement applicatif.

## Points fonctionnels à vérifier

- `label` principal unique et `alternativeLabels` ; `label: null` permis pour
  une adresse sans libellé propre.
- Coordonnées WGS84 et projections natives disponibles, avec EPSG et nom usuel ;
  arrondi uniquement à la publication, sept décimales en degrés et deux en mètres.
- `source` et `insee` dans chaque état métier ; enrichissements uniques au niveau
  de la ligne, depuis les tables courantes au snapshot de génération.
- AFNOR et interopérabilité pour les trois types ; parcelles et couples
  `postalRouting` pour les adresses ; `postalCodes` conservé dans l'état métier.
- Métadonnées seules modifiées : événement `updated` possible même lorsque les
  deux états métier sont identiques. Leur stockage historique n'est pas séparé
  dans ce lot et aucune ancienne valeur n'est purgée.
- DIFF BAN : `created`, `updated` et `disabled` consolidés sur une période.
  Une création finale désactivée peut conserver `created` et `status: disabled`.
- DIFF de signalements : propositions `toCreate`, `toUpdate`, `toDisable` face à
  la BAN courante, sans fenêtre temporelle ni application aux objets BAN.

## Vérifications et limites

Le [guide de l'exporteur](apps/ban-core-exporter/README.md) décrit les commandes
de construction, les tests de contrat, les flux vides et la documentation FR/EN.
Les suites unitaires n'exigent pas de services ; les intégrations restent explicites.

La [qualification PostgreSQL 0.5](apps/ban-core-exporter/docs/publication-validation.md)
contrôle les requêtes des trois types d'objets et les signalements sur une instance
jetable dédiée. Le [guide des signalements](apps/ban-core-exporter/docs/change-reports.md)
détaille leur flux et les intégrations complémentaires.

Une validation de schéma ne remplace ni la qualification SQL, ni les essais S3
réels, ni une mesure nationale. Les procédures et mesures historiques PostgreSQL
sont dans le [guide de performance](packages/prisma-client/tests/README-performance.md) ;
les benchmarks et migrations ne sont jamais exécutés implicitement par la relecture.
