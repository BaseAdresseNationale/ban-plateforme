# Reprendre les codes de voie historiques dans target-key

L’objectif est de retrouver les codes déjà diffusés lorsqu’une BAL nécessite un
calcul de clé. La commande lit un fichier JSON préparé par l’opérateur et initialise
le registre PostgreSQL `target_key`, commune par commune. Elle ne crée aucune
adresse ni commune administrative et ne contacte ni MongoDB ni RabbitMQ.

## 1. Essayer sans base de données

Dans un terminal à la racine du dépôt, utiliser les versions du
[manifeste](../../../package.json) et un espace de travail déjà installé et compilé
(voir [Démarrage](../README.md#démarrage)). Inutile de lancer le service.
L’exemple crée un fichier temporaire privé avec une commune fictive, un ancien
nom de voie et deux toponymes partageant un code.

```sh
# Création de l’inventaire fictif
essai=$(mktemp)
cat > "$essai" <<'JSON'
{
  "source": "essai-96001-1",
  "communes": [{
    "cog": "96001",
    "complete": true,
    "pseudoCodes": [
      { "codeCommune": "96001", "codeVoie": "ab12", "nomVoie": "Ancien nom" }
    ],
    "published": [
      { "idVoie": "96001_AB12", "nomVoie": "Voie A",
        "toponymId": "00000000-0000-4000-8000-000000000001" },
      { "idVoie": "96001_ab12", "nomVoie": "Voie B",
        "toponymId": "00000000-0000-4000-8000-000000000002" }
    ]
  }]
}
JSON

# Simulation locale
node apps/target-key/dist/importHistoricalCli.js "$essai"
```

Après l’avertissement sur la casse du code, la commande affiche cette ligne.

```json
{"commune":"96001","status":"ready","codes":1,"codeCaseVariants":1,"issues":{}}
```

`codes` compte les codes distincts, pas les voies. Les deux Ban-ID restent
distincts. `ready` indique que le fichier passe les contrôles locaux. La commande
n’a pas vérifié la destination ni la réalité de l’historique.

Pour voir un refus, simuler un inventaire incomplet dans le même terminal.
La commande renvoie `blocked`, `incomplete-source` et un code de sortie de 1.

```sh
# Modification du seul inventaire fictif
node --input-type=module - "$essai" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const fichier = process.argv[2]
const inventaire = JSON.parse(readFileSync(fichier, 'utf8'))
inventaire.communes[0].complete = false
writeFileSync(fichier, JSON.stringify(inventaire))
JS
node apps/target-key/dist/importHistoricalCli.js "$essai"
```

```sh
# Nettoyage de l’exemple
rm -- "$essai"
```

## 2. Constituer un inventaire réel

Suivre d’abord le [passage de relais par commune](../README.md#passage-de-relais-par-commune).
Arrêter les anciennes attributions, attendre la fin des reprises et maintenir les
nouvelles attributions suspendues. Une écriture tardive peut invalider l’inventaire.

L’extraction est à réaliser séparément, en lecture seule. Dans l’ancien modèle
MongoDB, vérifier les collections et leur périmètre sur la source autorisée.
Exemple dans `mongosh`, connecté à une **copie isolée** de cette source, après
vérification de la base sélectionnée. Adapter le code commune. Les requêtes
ci-dessous ne renvoient que les effectifs.

```js
const cog = '96001'
db.pseudo_codes_voies.countDocuments({ codeCommune: cog })
db.voies.countDocuments({ codeCommune: cog })
```

Avec l’outil d’export autorisé, appliquer ce même filtre sur chaque collection.
Exporter uniquement les champs du tableau, sans `_id`, dans un répertoire privé
hors du dépôt. Pour chaque commune, reporter les champs dans les deux tableaux
du modèle ci-dessus. Chaque document devient une entrée du tableau correspondant.

| Source historique | Tableau JSON | Correspondance |
|---|---|---|
| `pseudo_codes_voies` | `pseudoCodes` | Conserver `codeCommune`, `codeVoie` et `nomVoie`, y compris les anciens noms. |
| Voies et lieux-dits diffusés, notamment `voies` | `published` | Conserver `idVoie` entier et `nomVoie`. Reporter `banId` dans `toponymId` uniquement si le lien avec le toponyme BAN est confirmé. Sinon omettre ce champ. |

Ne pas déduire le Ban-ID du nom, d’une clé d’adresse ou de l’identifiant MongoDB.
Conserver le code effectivement diffusé, même si un autre code FANTOIR est disponible.
Comparer les effectifs avant regroupement et vérifier les publications manquantes
dans les archives disponibles. Une collection courante peut être incomplète.

- Donner à `source` une référence stable et non sensible, par exemple `inventaire-96001-1`.
  Utiliser 1 à 160 caractères parmi les lettres ASCII, chiffres et `_ . / : @ -`, sans espace.
- Utiliser une seule entrée par `cog`, sous forme de chaîne, en conservant les zéros
  initiaux (cinq chiffres, ou `2A` ou `2B` suivis de trois chiffres). Utiliser
  le code de la commune actuelle, y compris pour les communes
  nouvelles. `codeAncienneCommune` ne sert pas à lever les ambiguïtés.
- Garder `complete: false` jusqu’à vérification des deux sources et de la coupure.
  Les deux tableaux sont obligatoires. Ils peuvent être vides uniquement si cette
  absence de données est vérifiée avant de déclarer l’inventaire complet.

## 3. Simuler puis appliquer

Dans le terminal à la racine du dépôt, remplacer le chemin par celui du fichier
contrôlé. Pour une première bascule, commencer par une commune.

```sh
# Contrôle de l’inventaire
inventaire=/chemin/prive/inventaire.json
node apps/target-key/dist/importHistoricalCli.js "$inventaire"
```

Examiner chaque résultat. En cas de blocage, conserver les sources intactes.

| Diagnostic | Vérification à effectuer |
|---|---|
| `incomplete-source` | Contrôler les deux extractions et la fin des écritures historiques. |
| `foreign-road-prefix` | Vérifier le préfixe de `idVoie` et le `codeCommune` éventuel de `pseudoCodes`. Faire arbitrer un changement de commune. |
| `invalid-road` | Vérifier le code alphanumérique de 1 à 32 caractères, le nom non vide de 512 caractères normalisés au plus et le format du Ban-ID éventuel. |
| `ambiguous-toponym` | Un même Ban-ID désigne plusieurs codes dans la commune. Vérifier les correspondances. |
| `ambiguous-label` | Plusieurs codes partagent un nom normalisé et au moins un couple nom et code manque de Ban-ID confirmé. Vérifier les liens sans inventer d’identifiant. |

Une structure invalide ou un `cog` répété interrompt la lecture du fichier entier.
Ne jamais supprimer une voie pour obtenir `ready`.

Avant l’écriture, vérifier la migration `0014_target_key_registry`, l’instance,
le port, la base et le compte PostgreSQL. Fournir `PG_URL` via le mécanisme de
secrets prévu. La commande vérifie le **nom de la base** indiqué après `--apply`.
Deux serveurs peuvent héberger des bases de même nom.

Dans le même terminal, conserver `inventaire` et remplacer `NOM_BASE_ATTENDU`
par le nom vérifié indépendamment de `PG_URL`.

```sh
# Écriture dans le registre vérifié
node apps/target-key/dist/importHistoricalCli.js "$inventaire" --apply NOM_BASE_ATTENDU
```

## 4. Contrôler et reprendre

Dans un client SQL connecté à cette même destination, adapter le code commune.
Cette requête permet de contrôler le registre avant toute nouvelle attribution.

```sql
SELECT c.cog, c.initialized, c.source,
       (SELECT count(*) FROM target_key.code WHERE cog = c.cog) AS codes,
       (SELECT count(*) FROM target_key.binding WHERE cog = c.cog) AS liens
FROM target_key.commune AS c
WHERE c.cog = '96001';
```

Vérifier que `initialized` vaut vrai, que `source` reprend la référence suivie
de `@sha256:` et de l’empreinte, que le nombre de codes correspond à la simulation
et que les liens correspondent aux Ban-ID distincts confirmés. Réactiver les
allocations uniquement pour les communes contrôlées.

- `initialized` indique une première initialisation réussie.
- `already-initialized` indique que la référence et l’empreinte du contenu normalisé
  correspondent. Le rejeu laisse le registre intact.
- `registry-conflict` signale un autre inventaire ou un registre déjà alimenté.
  Suspendre la bascule et examiner l’écart sans effacer les associations.

Un code de sortie de 1 peut coexister avec des communes déjà validées. Après une
interruption technique, diagnostiquer la cause et rejouer le même fichier avec
la même référence. Une attribution historique découverte après coup demande
un examen manuel. Un rejeu ne la réconcilie pas.
