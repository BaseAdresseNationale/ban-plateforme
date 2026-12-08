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

### Recette manuelle

<!-- Donner un parcours qu’un humain peut effectuer sans lire les tests : branche/étage, versions, environnement isolé, données et configuration nécessaires. Ne pas supposer les prérequis d’une autre PR déjà en place. -->
<!-- Annoncer le terminal/client et le répertoire une seule fois par séquence. Regrouper les consignes communes ; ne rappeler le contexte que lors d’un changement de terminal/client ou pour préserver des variables. -->
<!-- Employer des commentaires nominaux courts pour les effets du code (« Création automatique du dossier… », « Vérification du fichier… »). Placer dans la prose les seules actions manuelles : valeurs à remplacer, réponses à saisir. Éviter « Cette commande… » à répétition et les explications qui doublonnent les commentaires. -->
<!-- Décrire dans l’ordre les manipulations (terminal, interface ou client HTTP), avec commandes commentées, URL complètes, authentification sans secret et résultat observable attendu à chaque étape. Inclure un cas nominal et un refus pertinent. -->
<!-- Terminer par l’arrêt des processus et le retrait des seules ressources créées pour la recette. Pour une PR documentaire, remplacer le parcours applicatif par une vérification éditoriale ; supprimer les étapes sans objet. -->

1. **Préparation :** [terminal/client et répertoire pour la séquence ; configuration ou données d’essai ; résultat attendu].
2. **Manipulation :** [blocs commentés brièvement ; valeurs ou réponses à fournir manuellement ; résultat attendu].
3. **Cas d’erreur :** [action ; refus ou diagnostic attendu].
4. **Nettoyage :** [processus et ressources propres à cet essai].

**État de la recette :** [proposée non exécutée / partiellement vérifiée / exécutée ; date, contexte et limites].

### Tests automatisés

<!-- Commandes commentées pour les suites et contrôles, versions réellement utilisées, résultats, contrôles non réalisés et causes. Conserver cette section séparée de la recette humaine ; ne pas présenter un test vert comme une manipulation manuelle effectuée. -->

### Périmètre technique

<!-- Composants concernés et adaptations indispensables, sans recopier leur documentation. -->

### Ordre de relecture

<!-- Commits ou fichiers, dans l'ordre, avec leur rôle. -->
<!-- Pour une stack : lier les PR prérequises, préciser leurs branches et la branche cible, puis l’ordre réel de fusion. Distinguer les stacks parallèles des étages successifs ; ajouter un graphe si utile. -->

### Limites

<!-- Exclusions, divergences et prérequis restants. -->

### Provenance

<!-- Travaux antérieurs et écarts importants ; leur lecture ne doit pas être un prérequis. -->
