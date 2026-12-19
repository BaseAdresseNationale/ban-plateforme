# Démonstration DSFR des signalements — ne pas fusionner

Interface temporaire de présentation, sur une branche dérivée de 18.c.5. Elle utilise
les vraies API du projet ; les propositions ne sont jamais appliquées aux objets BAN.
Les quatre pages réutilisent une seule coque HTML, les ressources DSFR 1.15.4 locales
et des modules JavaScript natifs. Aucun serveur frontend ou CDN n'est nécessaire.

## Préparer l'environnement

Les versions Node.js et pnpm indiquées par le dépôt, Docker et une infrastructure de développement dédiée.
Suivre l'[installation du projet](../../../README.md) et les
[migrations PostgreSQL](../../../packages/prisma-client/migration.md).
Le `.env` doit désigner la même base et le même broker pour tous les services.
La migration `0015_change_reports` est requise ; `pnpm run dev` ne l'applique pas.
Les ressources partagées avec d'autres worktrees ne sont pas isolées automatiquement.

```sh
# Installer les versions verrouillées du projet et le DSFR prévu par cette branche.
pnpm install --frozen-lockfile

# Générer le client Prisma et compiler.
pnpm db:generate
pnpm build
```

Ajouter ces valeurs au `.env` de développement :

```dotenv
REPORT_DEMO_ENABLED=true
HOST=127.0.0.1
PORT=3000
EXPORT_STORAGE=local
# Chemin ABSOLU, partagé par l'API et l'exporter ; adapter à votre checkout.
EXPORT_OUTPUT_DIR=/chemin/absolu/ban-platform/working/demo-exports
# Facultatif : vérifier aussi la projection MongoDB.
REPORT_MONGO_ENABLED=true
```

Le démarrage complet inclut MongoDB et les enrichisseurs BAL.
Pour `old-district`, préparer la base Gazetteer selon son
[README](../../old-district/data/README.md). Ce fichier SQLite reste hors Git.

## Préparer Cocorico — facultatif

Les pages acceptent un CSV conforme concernant n'importe quels objets disponibles dans
la base. Le fichier téléchargeable d'exemple nécessite les données fictives Cocorico.

Sur une **base locale dédiée et vierge, dont le schéma et les migrations sont déjà
installés**, utiliser le chargeur ci-dessous. Le nom doit commencer par
`ban_reports_demo_` ou `ban_reports_manual_`. L'identité PostgreSQL doit correspondre aux
arguments fournis. Le chargeur refuse une base distante, une base métier peuplée ou
un import déjà présent ; il ne réinitialise rien et ne lit que la fixture versionnée.

```sh
# Fournir explicitement l'URL de cette base locale ; le script ne charge aucun .env.
export PG_URL='<URL PostgreSQL de la base locale de démonstration>'

# Installer les données fictives uniquement dans cette base vérifiée et vide.
REPORT_DEMO_ENABLED=true pnpm --filter @ban/ban-core-api demo:fixtures -- \
  --database ban_reports_demo_local --user '<rôle PostgreSQL de test>'
```

Résultat : 1 commune, 16 toponymes, 21 adresses, code INSEE `96001`.
Un second appel est refusé pour préserver les données. Ne pas supprimer la base
ou les données pour contourner ce refus ; utiliser une nouvelle destination dédiée.

## Token et démarrage

Les tokens sont ceux de l'API permanente, avec `submit` pour contribuer et `read` pour
consulter, suivre et exporter. Le suivi d'import/export et le téléchargement sont
réservés au producteur propriétaire, même avec le droit `read`.

```sh
# Préparer un répertoire privé neuf pour recevoir les secrets temporaires.
DEMO_TOKEN_DIR=$(mktemp -d)

# Créer les tokens sur la base de développement explicitement désignée par PG_URL.
pnpm --filter @ban/ban-core-api reports:tokens -- \
  --sources "$PWD/apps/ban-core-api/docs/change-reports/sources.example.json" \
  --output "$DEMO_TOKEN_DIR/tokens.json"

# Démarrer l'infrastructure et tous les services avec le .env de ce checkout.
pnpm run dev
```

Ouvrir **http://127.0.0.1:3000/demo/change-reports/submit**. Déplier « Accès producteur »
et saisir la valeur `token` d'un producteur du fichier privé. Le token n'est pas testé
à l'enregistrement : le premier appel à l'API vérifie sa validité et ses droits.
Il est masqué et conservé dans `sessionStorage` ; « Effacer le token » l'enlève de
l'onglet. Aucun token n'est placé dans les URL, le CSV ou les fichiers versionnés.
Le script de tokens ne charge pas de `.env` ; `pnpm run dev`, lui, charge et exporte
celui de la racine. Ne pas lancer un second writer de signalements en supplément.

## Parcours de présentation

1. **Déposer un CSV** : télécharger l'exemple, le sélectionner puis l'envoyer.
   L'identifiant affiché est celui de l'import, pas d'un signalement. Après traitement,
   le premier import doit afficher **2 créations, 3 modifications, 2 désactivations**,
   aucun déjà connu et aucune erreur. Les lignes multipositions sont regroupées.
2. **Rejouer le même fichier**, avec le même producteur : bilan **0 nouveau,
   7 déjà connus**. Une référence externe réutilisée avec un autre contenu est une erreur.
3. **Signalements d'une commune** : saisir `96001`, éventuellement filtrer par statut,
   puis ouvrir une fiche. « Charger la suite » utilise la pagination de l'API.
4. **Suivre un signalement** : lire son statut, son origine et sa révision. La comparaison
   distingue la référence conservée à la soumission de la proposition calculée ; elle
   n'assimile pas la référence à la BAN actuelle. Les différences sont signalées aussi
   par du texte. Les changements demandés à la soumission sont consultables séparément.
5. **Exports** : demander un FULL puis un DIFF du département fictif `96`, attendre
   `Terminé`, télécharger le NDJSON. Les demandes antérieures restent consultables par
   leur identifiant avec un token du même producteur.

Les imports et exports en cours sont actualisés toutes les deux secondes, puis le suivi
s'arrête à leur état terminal ou au changement de page/token. Un nouvel appel manuel
permet de reprendre un suivi interrompu. Les fiches s'actualisent à la demande.
Les statuts des signalements restent `pending`, `obsolete`, `conflict` ; il n'existe
aucun bouton de validation/rejet ni chronologie historique inventée.

L'interface envoie le fichier directement en `text/csv`, sans champ multipart supplémentaire.
Ce chemin existant évite la limite multipart observée avec le couple fichier + champ
`format` dans l'API actuelle ; cette PR jetable ne modifie pas cette route permanente.

## Routes et arrêt de la démo

Les pages publiques de cette démo sont `/submit`, `/reports`, `/report`, `/exports`
sous `/demo/change-reports/`. Les opérations utilisent les
[API existantes](../docs/change-reports/api.md). Seuls le bilan final et le téléchargement
ajoutent des endpoints, décrits dans [openapi.yaml](openapi.yaml).
Ils n'acceptent aucun chemin de fichier et contrôlent token, droit et producteur.
Les fichiers et les liens symboliques pointant hors du répertoire d'exports sont refusés.

Avec `REPORT_DEMO_ENABLED` absent ou différent de `true`, toutes les pages, ressources,
exemples et routes de cette interface retournent `404`. Les API permanentes restent
disponibles. Aucun changement de schéma ni migration n'est ajouté par cette PR.

## Vérifier

```sh
# Exécuter les tests ciblés de la démo, sans base ni écoute réseau.
pnpm --filter @ban/ban-core-api exec vitest run src/demo

# Compiler et vérifier toutes les suites, avec les variables fictives documentées.
pnpm build
pnpm test
```

Pour les suites ordinaires historiques, utiliser les valeurs fictives :
`PG_URL=postgres://127.0.0.1:1/unused`, `PG_HOST=127.0.0.1`, `PG_PORT=1`, `PG_DB=unused`,
`PG_USER=test`, `PG_PASSWORD=test`, `MONGO_HOST=127.0.0.1`, `MONGO_PORT=1`,
`MONGO_DB=unused`, `RABBITMQ_HOST=127.0.0.1`, `RABBITMQ_PORT=1`,
`RABBITMQ_USER=test`, `RABBITMQ_PASSWORD=test`. Ne pas charger de configuration personnelle
pour les tests. Les intégrations optionnelles ignorées ne sont pas couvertes par
la suite ordinaire.

### Recette réalisée

- Compilation complète et suite ordinaire : **469 tests réussis**, 15 intégrations
  optionnelles ignorées ; dont **74 tests API**, avec 14 nouveaux tests de démo.
- Environnement isolé démarré par `pnpm run dev`, migrations réelles sur base neuve,
  Gazetteer initialisé et projection MongoDB activée. Le chargeur Cocorico fonctionne
  et refuse un second chargement dans la base désormais peuplée.
- HTTP réel : bilan 2/3/2, rejeu 0 nouveau + 7 connus, import partiel 6 acceptés +
  1 erreur, deux lignes multipositions comptées comme une proposition, FULL/DIFF
  téléchargés et empreintes vérifiées, refus des accès d'un autre producteur.
- Navigateur : bilans, liste, comparaison, demande/suivi d'export et bouton de téléchargement,
  erreur de token et effacement, menu mobile à 390 px, navigation clavier et absence de
  débordement horizontal. Un auteur contenant du HTML reste du texte, sans image injectée.
- Limite de l'automatisation : le sélecteur natif de fichier n'a pas pu être piloté jusqu'au
  bout. Aucun import n'avait été créé par cette tentative ; l'envoi CSV brut a ensuite
  été vérifié par HTTP, et son bilan affiché dans le navigateur. Ce contrôle ne constitue
  pas un audit RGAA complet.
