# Identifiants legacy dépréciés

## Contrat et référence historique

Le consommateur `target-key` enrichit les lignes avant `bal.enriched.target-key`.
Le writer transporte chaque identifiant dans `meta.ban.legacyDeprecatedId` ; les
validateurs de persistance le conservent. La publication Mongo et la route lookup
nécessitent des composants distincts du calcul des identifiants.

La référence de comportement est BAN/ID-Fix, inspectée sur `origin/master`
`a47346170d4a5a8a80fd26178e696e691569df37`, notamment
`lib/api/consumers/format-to-legacy-helpers.js`, et ID-Fix `origin/master`
`a829d6e1805de2c536895c010a7ec3f71e7ac337`,
`src/bal-converter/helpers/bal-to-ban.ts` et `bal-addr-to-ban-addr.ts`.
ID-Fix regroupe les lignes par UUID puis accumule les positions. Ce traitement
n'utilise donc jamais la position ou la clé d'interop comme nouvelle identité.
Sans UUID, les alias utilisent les règles de regroupement du writer avec un
code commune en majuscules pour cette comparaison locale. Deux positions en
`2A001` et `2a001` peuvent ainsi partager un même alias. Les valeurs de la
BAL et les identités persistées par le writer ne sont pas modifiées. Ce mode
ne fournit aucun UUID BAN et ne garantit pas une identité entre deux BAL.

Écarts assumés :

- L'ancien export BAN/ID-Fix recalculait les identifiants après l'écriture. Ici,
  `target-key` les prépare avant le writer, à partir de la clé d’interop retenue par le service.
- BAN/ID-Fix utilisait un suffixe `__0` ajouté à l'identifiant entier pour une
  collision d'adresse. Le nouveau contrat change seulement la partie voie,
  comme demandé pour cette refonte. Le fallback HMAC-SHA256 de six caractères
  observé pour les toponymes est réutilisé pour ces collisions ; les réessais
  ajoutent un compteur à l'entrée du hash, jamais à la clé d'interop source.
- Le chemin `compose` génère d'abord les codes voie avec son générateur puis
  recalcule les clés d'interop des numéros. Ici, une clé BAL conforme hors `x…`
  reste redistribuée intacte ; seul l'identifiant legacy peut diverger.
- Aucune conservation exacte d'anciens identifiants ou d'anciennes URL, aucune
  recherche de collisions dans d'autres BAL, aucune réservation permanente.

Le registre persistant des codes voie et son générateur pseudo-aléatoire BAN
historique ne sont pas modifiés. Les codes de collision legacy sont déterministes,
locaux à la BAL ; ils sont distincts du registre. Après 64 essais infructueux,
le message est invalide et suit la quarantaine confirmée du service.
Une publication retry/quarantaine non confirmée remet l'original en file : aucune
promesse d'exécution exactement une fois n'est faite.

## Changement de version

Le calcul des alias modifie les affectations de voies, les contributions et
les documents préparés pour la publication. Un acquittement RabbitMQ de
`target-key` ne garantit pas la publication par le writer.

Avant une première activation, distinguer les données BAN historiques des
traitements déjà engagés par une ancienne pile. Vérifier la présence de ces
derniers dans les files, dans `target_key.request`, dans les reçus du merger et
du writer et dans les préparations MongoDB. Une file vide ne suffit pas.

Si une ancienne pile a traité des dépôts, suspendre les nouvelles entrées et
terminer les traitements avec les versions qui les ont acceptés. Examiner
aussi les reprises différées et les quarantaines avant de changer de version.

- Un ancien reçu de lieu-dit isolé `99999` peut manquer du code de voie
  désormais requis. Sa reprise échoue même si la BAL est identique. Ne pas
  effacer le reçu ni attribuer silencieusement une nouvelle voie.
- Un ancien merger peut interpréter les alias comme des champs de la source.
  Remplacer le merger ne rend pas une nouvelle contribution identique à
  celle déjà reçue. Garder les consommateurs compatibles pour chaque dépôt.
- Le writer peut préparer des documents différents pour la même publication
  après un changement de version. Terminer les préparations en cours avec le
  writer d’origine et vérifier les manifestes visibles par commune.

Après la première écriture d’alias, un ancien writer peut les supprimer lors
du remplacement de `meta.ban`. Bloquer la reprise des écritures par cet ancien
writer tant que la conservation des alias n’a pas été vérifiée sur une copie
isolée. Si une reprise reste incompatible, conserver les reçus et interrompre
la bascule jusqu’à validation d’une procédure de transition.

## Recette manuelle sans services

**État : recette terminal exécutée le 5 décembre 2026**, sous Node.js 24.11.1 et
pnpm 10.12.4 : positions partagées, collision distincte, rejeu identique et refus
constatés. Les tests automatiques restent distincts, décrits dans
[TESTING.md](../TESTING.md). Aucun token, PostgreSQL,
MongoDB, RabbitMQ ou `.env` n'est requis pour cette recette pure de préparation.

Dans un terminal à la racine du dépôt, utiliser les versions de Node.js et pnpm
du manifeste. Installer les dépendances verrouillées puis construire le
package d'identités partagé :

```sh
# Installation des dépendances verrouillées sans scripts d'installation
pnpm install --frozen-lockfile --ignore-scripts
# Compilation de la règle d'identité partagée
pnpm --filter @ban/shared-lib build
```

Exécuter le bloc suivant ; les données fictives sont créées en mémoire. La première
adresse possède deux positions, la seconde possède un UUID distinct et la même clé
d'interop. Le bloc affiche les identifiants, les clés d'interop et le résultat du rejeu.

```sh
# Préparation de deux objets fictifs et de trois lignes BAL
node --import tsx --input-type=module <<'JS'
import { enrichMessage, prepareMessage } from './apps/target-key/src/keys.ts'
const ids = [1, 2, 3, 4].map(n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`)
const row = {
  __balRowIndex: 0, id_ban_commune: ids[0], id_ban_toponyme: ids[1],
  id_ban_adresse: ids[2], commune_insee: '96001', voie_nom: 'Voie fictive',
  numero: 12, cle_interop: '96001_a001_00012', position: 'entrée', long: 0, lat: 0,
}
const input = prepareMessage({ id: 'legacy-recette', rows: [
  row, { ...row, __balRowIndex: 1, position: 'bâtiment', long: 0.1 },
  { ...row, __balRowIndex: 2, id_ban_adresse: ids[3] },
] })
const result = enrichMessage(input, {})
console.table(result.rows.map(row => ({
  legacyDeprecie: row.ban_enrich_legacy_deprecated_id_address,
  interop: row.cle_interop, uuid: row.id_ban_adresse,
})))
console.log('Rejeu identique :', JSON.stringify(result) === JSON.stringify(enrichMessage(input, {})))
try {
  prepareMessage({ id: 'legacy-invalide', rows: [row, row] })
} catch (error) {
  console.log('Refus attendu :', error.name)
}
JS
```

Attendre deux premières valeurs legacy identiques, une troisième distincte qui ne
change que le code voie, trois clés d'interop inchangées, puis `Rejeu identique : true`.
Le cas d'erreur doit afficher `InvalidTargetKeyInput` : deux index de ligne identiques
sont refusés avant toute écriture. Aucun processus ne reste actif et aucun fichier
de donnée n'est créé : aucun nettoyage de service ou de base n'est nécessaire.

Pour le parcours réel broker/registre, utiliser exclusivement les ressources
jetables des intégrations décrites dans [TESTING.md](../TESTING.md). L’activation de
la chaîne complète nécessite un suivi durable des enrichissements requis avant publication.
