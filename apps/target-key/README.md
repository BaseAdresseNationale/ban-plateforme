# target-key

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Lignes contrôlées"] --> B["target-key"] --> C["Clés pour le merger"]
  classDef etape fill:#70d7b3,stroke:#287962,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  class B etape
  class A,C donnee
```

Une clé permet de retrouver une voie ou une adresse. Si la clé fournie est valide et
permanente, le service la conserve.

## Clés et registre

Enrichit `bal.enriched.ban-district-admin` avant écriture BAN et publie `bal.enriched.target-key`.
Les clés de ciblage existantes restent inchangées. Le registre PostgreSQL `target_key`
conserve les codes de voie ; aucune lecture des objets BAN ou recherche FANTOIR.

- `cle_interop` reste la source brute. Une clé BAL prise en charge, conforme et non `x…`
  est redistribuée exactement dans `ban_enrich_retained_cle_interop`.
- Si la ligne décrit une adresse numérotée sans clé permanente valide, le service calcule
  `ban_enrich_deprecated_cle_interop` avec le code conservé ou un pseudo-code BAN
  historique de six caractères. La sélection utilise ce calcul.
- Une ligne sans numéro conserve ses clés de ciblage et, si elle existe, sa clé BAL
  permanente. Sans cette clé, le service laisse l'interopérabilité vide et passe sans
  allocation.
- Le numéro `99999` désigne un toponyme. Le champ source d'identifiant d'adresse
  est conservé tel quel, sans être validé ni utilisé pour un enrichissement
  d'adresse. Les clés de ciblage du toponyme et de la commune sont conservées.
- Une clé fournie prioritaire n'exige ni allocation ni commune initialisée. Elle
  n'enseigne pas le registre. Les clés d'interop restent non uniques et ne remplacent aucun UUID.
- Résolution : UUID dans la commune, puis libellé non ambigu, puis allocation.
  Normalisation v1 : NFC, espaces et casse ; accents et ponctuation conservés.
  Renommages et anciennes associations restent conservés ; ambiguïté = quarantaine.

### Exemple

Une BAL fictive fournit la clé `96001_a001_00012` pour le numéro 12. Le service
la conserve à la fois comme **clé fournie** et comme **clé retenue**. Si la BAL
ne fournit aucune clé et que le registre connaît le code `abc123` pour cette
voie, le service produit `96001_abc123_00012`. Cette valeur est alors la **clé
calculée** et la **clé retenue**. Dans les deux cas, une clé de ciblage comme
`96001~VOIE-FICTIVE~12` sert au rapprochement, et l’UUID BAN conserve son rôle
d’identifiant.

Entrée `{id, rows}` : id opaque de 1–128 caractères (format émis par l'API accepté),
1 à 100 000 lignes, profondeur maximale de 12 et 1 000 000 octets UTF-8 par
chaîne, y compris dans les colonnes annexes. Le numéro est facultatif.
Les numéros ordinaires vont de 0 à 99998, avec `99999` réservé au toponyme.
L’index de ligne est distinct. La voie source est limitée à 512 caractères et,
lorsqu'une allocation est nécessaire, le libellé normalisé doit respecter les
512 points de code du registre. Le suffixe est limité à 255 caractères.
Les clés d'interopérabilité fournies et calculées respectent la limite de 512
unités de chaîne du writer, contrôlée après mise en minuscules pour le calcul.
Les clés de ciblage finales sont limitées à 1024 unités de chaîne. Un dépassement refuse le dépôt sans allocation durable.
Voir les [limites de taille du message et du calcul](#reprises-et-limites).

Le writer conserve source/calcul dans `meta.interop`, sélection dans
`meta.interopSelection` et ciblage dans `meta.ban.targetKeys`. Sélection et ciblage sont
absents du FULL/DIFF public. Les identifiants legacy dépréciés suivent le contrat ci-dessous.
Les `DEPRECATED_cleInterop*` des parents, copiés depuis la dernière adresse du lot,
sont omis pour le flux enrichi. La projection Mongo d’une BAL sans UUID déjà prise
en charge continue de lire les champs de compatibilité lorsque l’enrichissement est absent.
Aucun document historique existant n'est réécrit par ce traitement.

## Identifiants legacy dépréciés

Avant le writer, `target-key` produit les champs
`ban_enrich_legacy_deprecated_id_district`, `ban_enrich_legacy_deprecated_id_toponym`
et `ban_enrich_legacy_deprecated_id_address`. Chaque objet reçoit ensuite son propre
`meta.ban.legacyDeprecatedId`. Ces identifiants sont **legacy et dépréciés** : ils ne
remplacent ni les UUID BAN, ni les clés de ciblage, ni la clé d'interop redistribuée.

La sélection est locale à la BAL : clé d'interop retenue pour l'adresse lorsqu'elle
est libre, préfixe commune/voie pour le toponyme et code commune pour la commune.
Le `merger` reprend ces trois champs uniquement depuis la contribution de `target-key`.
Une ligne sans clé retenue (notamment `99999`) conserve l’identifiant de commune.
Elle reprend celui du toponyme si une autre ligne du même objet fournit une clé.
Elle ne reçoit aucun identifiant historique d’adresse.
Dans une BAL avec UUID complets, un lieu-dit `99999` isolé reçoit un identifiant
de voie pour le lookup. Le service utilise le préfixe de la clé permanente du
lieu-dit ou, à défaut, le code de voie du registre de la commune initialisée.
En repli sans UUID complets, un tel lieu-dit ne déclenche aucune allocation.
Une collision entre objets distincts change seulement le code voie de l'identifiant
legacy. Les lignes/positions du même objet partagent son identifiant ; la clé source
et la clé retenue restent intactes. Le code de collision reprend le fallback HMAC
historique de six caractères, avec réessais bornés et déterministes. Il n'introduit
pas la convention temporaire `xNNN`. Le pseudo-code du registre de voies reste distinct.
Si le remplacement du code voie porte l’identifiant au-delà de 512 caractères,
le service refuse le dépôt avant validation de la transaction du registre.

L'unicité vaut pour les objets de la BAL de remplacement, sans réservation permanente.
Une BAL suivante peut réutiliser un identifiant. À version de traitement identique,
le rejeu retrouve les mêmes identifiants grâce au journal de requêtes. Avant tout
changement de version, vérifier les [conditions de reprise](docs/legacy-deprecated.md#changement-de-version).
Les identifiants legacy et leur sélection ne sont pas ajoutés aux
exports FULL/DIFF v0.4.

Identité : les UUID BAN, ou le regroupement sans UUID déjà utilisé par le writer
lorsque son mode de compatibilité est nécessaire. Cette règle commune est extraite
dans `@ban/shared-lib`, sans regroupement par position ou clé d'interop. `99999` est
un toponyme sans adresse et n'exige pas d'UUID adresse ; le numéro `0` en exige un
dans le mode avec UUID. Une commune ne peut pas avoir deux UUID distincts pour le
même code dans une BAL publiée : ce cas incohérent est refusé pour les identifiants
legacy, sans inventer un nouveau code de commune.

Le regroupement avec UUID utilise leur écriture canonique en minuscules, comme
`csv-bal-to-json-bal.ts` d’ID-Fix `a829d6e1805de2c536895c010a7ec3f71e7ac337`.
Deux casses du même UUID désignent donc le même objet et partagent le même legacy ;
les positions ne sont pas séparées et aucune collision communale artificielle n’est créée.
Les trois champs UUID de la BAL source restent inchangés : seule leur représentation
utilisée pour l’identité/le regroupement est canonisée, sans changer la valeur UUID.
La fonction pure partagée `canonicalBanUuid` laisse les chaînes non UUID intactes ;
elle est déjà utilisée par ce regroupement.

Sans UUID, le calcul local des identifiants historiques regroupe les variantes
de casse d’un même code commune. Par exemple, `2A001` et `2a001` désignent la même
commune. Les positions d’une même adresse conservent alors le même alias. Le code
reçu, la clé d’interopérabilité et les identités persistées par le writer restent
inchangés.

Les points d’entrée de pipeline qui lisent directement les champs source doivent
réutiliser cette égalité UUID pour le regroupement et la résolution des objets.

Procédure et écarts historiques : [legacy-deprecated.md](docs/legacy-deprecated.md).

## Démarrage

Utiliser les versions de Node.js et pnpm indiquées dans le manifeste racine. Fournir
explicitement `PG_URL`, `RABBITMQ_HOST`, `RABBITMQ_PORT`,
`RABBITMQ_USER`, `RABBITMQ_PASSWORD` et éventuellement `RABBITMQ_VHOST` (défaut `/`).
Aucun `.env` chargé par ce service. Construire Prisma et RabbitMQ avant le service :

```sh
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/shared-lib build
pnpm --filter @ban/target-key build
node apps/target-key/dist/index.js
```

La migration additive `0014_target_key_registry` est requise. Préparer les
communes du périmètre avant d'activer le calcul de clés en production. Une commune
non initialisée bloque tout dépôt qui nécessite un code de voie pour elle.

## Import historique des codes de voie

Préparer un instantané JSON à partir d'une extraction en lecture seule de la
collection historique `pseudo_codes_voies` et des identifiants de voie déjà
diffusés. Le champ `source` identifie cet instantané. Pour chaque commune,
`complete` atteste que les deux sources ont été vérifiées après la dernière
attribution par le producteur historique pour cette commune. Ajouter
`toponymId` uniquement après avoir confirmé le lien avec un toponyme BAN.

Le registre compare les codes sans tenir compte de la casse. Le compteur
`codeCaseVariants` indique combien de codes de la commune ont plusieurs
graphies, toutes sources confondues. Par exemple, `AbC1` et `abc1` comptent
pour un code à vérifier. Le diagnostic ne change ni l’empreinte ni les règles
d’import. Il reste visible même si le statut est `ready` et ne bloque pas
`--apply`. Avant toute application, faire confirmer que chaque groupe
désigne une seule voie. En cas de doute, laisser la commune incomplète.

### Passage de relais par commune

1. Identifier tous les traitements qui peuvent encore attribuer un code.
   Suspendre les nouvelles entrées pour la commune et laisser terminer les
   travaux déjà engagés, y compris les reprises. Vérifier les dernières
   écritures validées sur les deux sources et conserver la preuve de cette
   coupure avec la référence de l’instantané.
2. Empêcher de nouvelles attributions historiques, puis extraire les deux
   sources. S’il reste un doute, conserver `complete: false`. Si une écriture
   survient après l’extraction et avant l’import, refaire l’instantané.
3. Simuler, vérifier les diagnostics puis appliquer l’import. Activer les
   allocations par `target-key` uniquement après avoir vérifié l’initialisation
   de la commune avec le bon instantané. Garder l’ancien producteur arrêté
   pour cette commune.

Le verrou PostgreSQL ne couvre pas le producteur historique. Si une attribution
tardive est découverte après initialisation, suspendre les allocations de la
commune et faire examiner l’écart. Conserver les deux inventaires et le journal
des affectations. Rejouer l’import ne réconcilie pas les codes déjà attribués.

### Exemple d’instantané et commandes

```json
{
  "source": "inventaire-fictif-1",
  "communes": [
    {
      "cog": "96001",
      "complete": true,
      "pseudoCodes": [{ "codeVoie": "abc123", "nomVoie": "Ancienne voie fictive" }],
      "published": [{ "idVoie": "96001_abc123", "nomVoie": "Voie fictive" }]
    }
  ]
}
```

Depuis la racine du dépôt, après compilation du service, lancer d'abord la
simulation. Elle lit le fichier seul et rapporte les comptes et motifs de blocage
par commune. Vérifier la provenance et le périmètre avant de renseigner la
destination PostgreSQL dédiée et le nom de la base attendue.

```sh
node apps/target-key/dist/importHistoricalCli.js /chemin/instantane.json
node apps/target-key/dist/importHistoricalCli.js /chemin/instantane.json --apply NOM_BASE
```

L'application utilise `PG_URL` et initialise chaque commune dans sa propre
transaction. Deux voies de même nom peuvent conserver des codes différents si
chaque couple nom et code est confirmé par un Ban-ID de toponyme distinct.
Les homonymes non identifiés, les UUID associés à plusieurs codes et les
préfixes d'une autre commune bloquent la commune concernée. Dans `pseudoCodes`,
`codeCommune` doit correspondre au `cog` s'il est fourni. Cette vérification ne
porte pas sur `codeAncienneCommune`, qui peut être différent. Les identifiants
historiques à préfixe différent demandent un arbitrage hors de l'import. Un
instantané certifié complet peut être vide pour une commune sans historique.
Après une interruption, rejouer le même instantané. Une commune initialisée par
cet instantané est reconnue et un autre instantané est refusé pour cette commune.

## Reprises et limites

Une BAL arrive en un seul message JSON. Avant de consulter le registre, le
service vérifie trois limites indépendantes.

- **Corps complet** — 134 217 728 octets (128 Mio). Le service vérifie le corps
  brut avant de décoder le JSON, puis la représentation canonique du dépôt,
  y compris pour un objet déjà décodé.
- **Nombre de lignes** — 100 000 au maximum.
- **Calcul des clés** — 20 000 000 octets UTF-8. Ce budget comprend les
  métadonnées du message et les valeurs utiles de chaque ligne, comptées
  comme un tableau JSON sans répéter les noms des colonnes. Il inclut
  l’index, le code commune, la voie, le numéro, les trois identifiants BAN,
  le suffixe, la clé fournie et le complément de lieu-dit. Les valeurs
  absentes ou inutilisées comptent comme `null` (identifiant d’adresse pour
  `99999`, complément pour une ligne numérotée).

Par exemple, une longue colonne `source` compte dans le corps complet et
dans l’empreinte de reprise. Elle ne consomme aucun octet du budget de
calcul. Le service transmet les lignes dans leur ordre initial avec toutes
leurs colonnes et les enrichissements.

La contribution enrichie doit également tenir dans 128 Mio. Le contrôle
porte sur les octets UTF-8 du JSON complet avant validation des nouvelles
allocations PostgreSQL. Un dépassement mène en quarantaine. Le journal
indique `limit-body`, `limit-rows`, `limit-calculation` ou `limit-output`.

La quarantaine contient normalement `{reason, original}`. Si cette enveloppe
dépasse elle-même 128 Mio, le service transfère le corps brut reçu sans le
tronquer et place le motif dans l’en-tête AMQP `target-key-failure`. Vérifier
cet en-tête avant de décoder le message, qui peut contenir du JSON invalide.
L’acquittement attend dans les deux cas la confirmation du transfert.
Le [merger](../merger/README.md) contrôle séparément la taille après fusion.
Avant activation, vérifier que le broker accepte au moins 128 Mio par message.
Un plafond inférieur peut provoquer des refus même après le contrôle local.

Confirmation persistante et routable avant ACK. Trois reprises via
`ban.target-key.retry`, puis `ban.target-key.dead-letter`. La file de reprise
est de type quorum. Après 30 s, elle renvoie le message vers la seule file d'entrée
par l'échange par défaut, avec un transfert au moins une fois. Si la destination
est indisponible, RabbitMQ conserve le message jusqu'à confirmation du retour.
Une redélivrance peut survenir. La configuration suppose RabbitMQ 3.13 et la
fonctionnalité `stream_queue` active. Validation ou ambiguïté mène directement en
quarantaine. Si le transfert échoue, l'original est remis en file.

Au premier démarrage, le service crée `ban.target-key.retry` directement en
quorum et conserve les arguments de la file d'entrée. Si un vhost de recette
contient déjà une file classique du même nom, utiliser un vhost jetable neuf.
RabbitMQ refuse la redéclaration d'une file classique en quorum.

Le merger attend l’enrichissement réussi avant de préparer l’écriture. Une BAL en
quarantaine nécessite d’abord la correction du problème, puis un rejeu explicite.
Le rejeu conserve les allocations ; même id avec un autre contenu est refusé.
Le registre et le journal sont conservés sans purge automatique.

### Retour à une version qui limite le dépôt entier à 20 Mo

Une version ancienne peut refuser un dépôt déjà validé dans le registre
avant de retrouver ses allocations. Ne pas mélanger les deux générations.

1. Suspendre les dépôts BAL. Laisser la version compatible terminer les
   traitements, y compris les reprises après expiration de leur délai.
2. Dans RabbitMQ, vérifier que les files amont, `ban.target-key` et
   `ban.target-key.retry` affichent zéro message prêt et non acquitté.
   Examiner `ban.target-key.dead-letter` et les dépôts en attente du merger.
   [Vérifier la fin de la publication](../merger/README.md#transition-du-contexte-administratif).
3. Si la vidange est bloquée, conserver la version compatible pour le rejeu.
   Ne purger ni files, ni allocations, ni contributions. Une fois la vidange
   confirmée, remplacer les instances et vérifier une BAL fictive compatible
   avant de rouvrir les entrées.

Choix du 20 novembre 2026 : génération directe sans recherche FANTOIR ; priorité à la clé
BAL permanente. Source du pseudo-code : `ban-plateforme`, référence
`37c5b9bf706e19a78ab98b13052e1e1283ce1ae5`, `lib/util/base36.cjs` et
`lib/pseudo-codes-voies.cjs`. Format nominal conservé ; cas RNG 0/exponentiel corrigés.
Validation syntaxique locale BAL 1.4 (code de 4 caractères, pseudo-code de 6 caractères,
UUID et suffixes multi-segments),
sans prétendre valider un référentiel national ni imposer la même commune à la clé.
`quater`/`quinquies` fournis ne sont pas prioritaires : BAL attend `qua`/`qui`.
Le suffixe source et le calcul historique ne sont pas normalisés silencieusement.

`@nivalis/normadresse` passe de 2.0.1 à **3.2.0**, version exacte partagée avec
`beautifier`. La version précédente cherchait son CSV via une API Bun incompatible
Node.js ; 3.2.0 embarque ses règles, sans dépendance runtime ni patch local.
Les API `normalize`/`clearRulesCache` et les résultats de 14 exemples fictifs restent
identiques à 2.0.1 corrigée, sans prétendre à une équivalence exhaustive. La limite
nominale de 32 caractères et le repli si le normaliseur rend une chaîne vide restent
inchangés. [Version NPM](https://registry.npmjs.org/@nivalis%2Fnormadresse/3.2.0), publiée
le 27 février 2026, vérifiée le 20 novembre 2026 ; noms/suffixes longs testés sous Node.js 24.

Tests et environnement jetable : [TESTING.md](TESTING.md).
