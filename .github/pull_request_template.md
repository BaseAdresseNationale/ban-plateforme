*Contribution assistée par IA — [outil/éditeur] · [modèles/versions].*

<!-- Personnaliser, conserver les modèles précédents ; si inconnu, demander sans bloquer, sinon « non précisé ». Retirer sans IA. -->
<!-- Adapter la trame, supprimer les sections inutiles et remplacer les indications. -->
<!-- Titre GitHub, à saisir dans le champ titre : conserver le préfixe et l’identifiant du lot, puis nommer le service et son rôle lorsqu’un service précis est concerné.
Exemples :
Refonte Step 18.0.1 — Consignes pour agent IA
Refonte Step 18.A.1 — ban-core-api : santé du système
Refonte Step 18.E.1 — Fonctionnalité « Signalement » : contrats partagés et stockage
Refonte Step 18.E.3 — Fonctionnalité « Signalement » : ban-core-writer — persistance et réévaluation
Numérotation des stacks : voir AGENTS.md à la racine.
-->
<!-- Nommer le composant livré et son rôle en une phrase. -->

### Proposition

- **Mise en place :** ce que la PR apporte.
- **Objectif :** le besoin auquel elle répond.
- **Comment :** fonctionnement présenté en étapes ou liste lisible.

### Démarrer le composant

<!-- Prérequis/versions dans package.json, configuration, chargement réel du .env, lancement et URL. -->

### Interface

<!-- Même présentation par route : méthode/chemin, authentification, paramètres/corps, réponses et contrat. -->
<!-- Note par route si activation requise : commencer par son objectif, puis expliquer la configuration. -->

### Tester

<!-- Commenter chaque commande shell, ici et au démarrage : objectif concret, sans supposer Node/pnpm connus. -->
<!-- Appels reproductibles : URL complète, authentification, données fictives et résultats attendus. -->
<!-- Vérifications automatiques : commandes, résultats, contrôles non réalisés et causes. -->

### Périmètre technique

<!-- Composants concernés et adaptations indispensables, sans recopier leur documentation. -->

### Ordre de relecture

<!-- Commits ou fichiers, dans l'ordre, avec leur rôle. -->
<!-- Pour une stack : lier les PR prérequises, préciser leurs branches et la branche cible, puis l’ordre réel de fusion. Distinguer les stacks parallèles des étages successifs ; ajouter un graphe si utile. -->

### Limites

<!-- Exclusions, divergences et prérequis restants. -->

### Provenance

<!-- Travaux antérieurs et écarts importants ; leur lecture ne doit pas être un prérequis. -->
