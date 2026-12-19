# Consignes pour agent IA

## Livraison

- PR : fonctionnalité utilisée, tests et documentation ; nommer le composant et son rôle, suivre le [modèle](.github/pull_request_template.md), sections utiles seulement, accessibles aux débutants. Justifier les adaptations entre services ; isoler les nettoyages et refactorisations indépendants dans des branches et PR dédiées, par service ou composant partagé.
- Recette manuelle : pour toute PR modifiant un comportement, fournir une section distincte des tests automatisés, utilisable par un humain sans lire le code des tests. Décrire les prérequis, la configuration et les données d’essai, les manipulations ou commandes commentées, les résultats observables attendus, un cas d’erreur pertinent et la remise en état. Respecter le périmètre réellement disponible à cet étage ; expliciter les prérequis d’une recette de stack. Pour une PR purement documentaire, adapter à une vérification éditoriale.
- Clarté des manipulations : annoncer le terminal/client et le répertoire au début de chaque séquence, puis ne rappeler que les changements de contexte ou les variables à conserver. Employer des commentaires nominaux courts (« Création du dossier… », « Vérification de… ») pour les effets du code. Réserver les consignes dans la prose aux actions du testeur : valeurs à remplacer, réponses à saisir. Signaler les créations automatiques de dossiers/fichiers. Éviter les répétitions de lieu de saisie et les paraphrases du code à chaque bloc.
- État de la recette : distinguer parcours proposé, effectivement exécuté et partiellement vérifié ; indiquer date/contexte, résultats constatés et limites. Une suite automatisée réussie ne vaut pas exécution de la recette manuelle.
- Titre de PR : conserver le préfixe et l’identifiant du lot ; nommer le service par son nom technique lorsqu’un service précis est concerné. Pour un chantier organisé autour d’une fonctionnalité, utiliser `Fonctionnalité « Nom » : service — rôle` ; omettre le service pour un socle partagé.
- Numérotation de la refonte : socles communs en `.0.1`, `.0.2`, etc. ; une lettre par stack parallèle, puis un numéro par étage dépendant (`18.A.1` et `18.B.1` parallèles, `18.E.1` → `18.E.2` successives). Indiquer les PR prérequises et leurs branches, ainsi que l’ordre réel de fusion, dans le descriptif.
- PR assistée par IA : première ligne italique, outil/éditeur et modèles/versions réellement utilisés, précédents conservés. Si inconnus, demander à l’utilisateur sans bloquer le travail ; à défaut « non précisé », jamais deviner.
- Pour les branches créées par un agent, préférer un nom de la forme
  `[type-d-objectif]/[sujet-principal]`, avec un préfixe usuel comme `fix/`,
  `feature/` ou `docs/`. Omettre toute mention de l’outil d’IA utilisé.
- Commits atomiques avec tests/documentation, vérifiés sur leur propre contenu : `type(périmètre): sujet` en français, identifiant de lot conservé ; ne pas harmoniser rétroactivement les messages.
- Logique métier dans son service ; partage uniquement pour des consommateurs identifiés.
- Respecter la base et les autres chantiers ; ne pas modifier un autre dépôt ni réécrire une autre branche sans instruction.
- Faire valider les arbitrages métier/architecture ; poursuivre les parties indépendantes autorisées.
- Push, PR, fusion, déploiement et réécriture publiée : accord explicite pour chacun ; réécriture sur la seule branche autorisée, avec `--force-with-lease`.

## Code et vérifications

- Code léger dès la conception : choisir la solution la plus simple répondant au besoin actuel, avec des responsabilités claires et des flux directs. Limiter les états, couches, dépendances et abstractions à ceux dont l'utilité est démontrée ; réutiliser l'existant pertinent et anticiper uniquement les besoins validés.
- Privilégier la lisibilité, la robustesse et la facilité de maintenance, sans quota de lignes ni objectif de réduction chiffré. Toute simplification conserve les fonctionnalités, contrats, validations, gestion d'erreur et garanties de reprise ; vérifier les impacts sur les performances lorsque pertinent.
- pnpm, ESM ; versions requises dans les manifestes (`engines`, `packageManager`, dépendances) et lockfile. Vérifier API/syntaxes et documentation correspondantes ; aucune mise à niveau implicite.
- Style Biome dès l'écriture : deux espaces, guillemets simples, LF, 100 caractères, points-virgules si nécessaires ; `const` préféré, pas de `var`, égalité stricte, aucun import/variable inutilisé, éviter `any`.
- Imports : Node → externes → `@ban/*` → locaux, groupes séparés et tri lexicographique. Conserver l'ordre des initialisations et `.js` NodeNext ; utiliser `import type` et `node:`.
- Suivre la configuration qualité et `CONTRIBUTING.md` s'il existe ; installation/migration Biome, changements d'outillage et formatage global restent des lots distincts.
- Avant changement fonctionnel, relever la référence ; vérifier comportements/régressions ciblés. Rapporter commandes, versions utilisées, résultats, échecs préexistants et contrôles non réalisés sans masquer les diagnostics.
- Un test homonyme par cible, scénarios regroupés ; justifier les tests transversaux. Ne retirer aucune assertion ni désactiver de test pour obtenir du vert. Une réorganisation ou paramétrisation conserve la portée des scénarios et des assertions ; ne pas réduire la couverture pour alléger l'implémentation.
- Unités sans services ni connexion/écoute réseau à l'import ; intégrations explicites. Documentation seule : pas de suite applicative.

## Environnement et documentation

- Un worktree n'isole pas les services : données fictives, ressources jetables dédiées, ports loopback libres ; aucun `.env` personnel, base existante/restaurée/de production ou worker partagé.
- Vérifier destination/identité avant migration, seed ou nettoyage ; nettoyer uniquement les ressources créées pour la tâche. Ne pas modifier services, ports ou volumes existants sans instruction, ni lancer les scripts globaux par défaut.
- Aucun secret, UUID métier réel, donnée personnelle ou fichier de production dans les fixtures, commits ou livrables ; logs sans identifiants/URI de connexion ni messages complets.
- Aucune réparation, réaffectation ou réactivation silencieuse de données historiques.
- Déclarer toute nouvelle variable de configuration d’exécution dans `.env.example`, avec une valeur fictive ou neutre et, si nécessaire, son unité et sa valeur par défaut. Documenter les variables réservées aux tests dans la recette du composant.
- OpenAPI : contrats HTTP ; README : rôle/configuration/procédures ; modèles de configuration sans secrets. Ne pas dupliquer dans les consignes locales.
- Pérennité : dans les documents, commentaires et messages durables,
  décrire le fonctionnement et ses raisons sans dépendre de noms ou
  numéros de PR, de branches de travail ou de lots temporaires.
  Réserver ces références aux commits, descriptifs de PR et notes de
  travail. Les références techniques nécessaires aux procédures Git
  restent admises.
- Notes dans `working/` ignoré ; décisions durables, contrats et procédures versionnés auprès du composant.

Références et commandes : [projet](README.md), [RabbitMQ](RABBITMQ.md), [PostgreSQL](documentation/postgresql/README.md), manifests concernés.
