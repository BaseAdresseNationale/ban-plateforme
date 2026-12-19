# target-key

Enrichit `bal.parsed` avant écriture BAN et publie `bal.enriched.target-key`.
Les clés de ciblage existantes restent inchangées. Le registre PostgreSQL `target_key`
conserve les codes de voie ; aucune lecture des objets BAN ou recherche FANTOIR.

## Clés et registre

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
  n'enseigne pas le registre. Les clés restent non uniques et ne remplacent aucun UUID.
- Résolution : UUID dans la commune, puis libellé non ambigu, puis allocation.
  Normalisation v1 : NFC, espaces et casse ; accents et ponctuation conservés.
  Renommages et anciennes associations restent conservés ; ambiguïté = quarantaine.

Entrée `{id, rows}` : id opaque de 1–128 caractères (format émis par l'API accepté),
1–100000 lignes, JSON total ≤20 Mo et profondeur ≤12. Le numéro est facultatif.
Les numéros ordinaires vont de 0 à 99998, avec `99999` réservé au toponyme.
L’index de ligne est distinct. La voie source est limitée à 512 caractères et,
lorsqu'une allocation est nécessaire, le libellé normalisé doit respecter les
512 points de code du registre. Le suffixe est limité à 255 caractères.
Les clés d'interopérabilité fournies et calculées respectent la limite de 512
unités de chaîne du writer, contrôlée après mise en minuscules pour le calcul.
Les clés de ciblage finales sont limitées à 1024 unités de chaîne. Un dépassement refuse le dépôt sans allocation durable.
Les objets décodés ont les mêmes limites que les chaînes JSON.

Le writer conserve source/calcul dans `meta.interop`, sélection dans
`meta.interopSelection` et ciblage dans `meta.ban.targetKeys`. Sélection et ciblage sont
absents du FULL/DIFF public. Aucun identifiant CSV/lookup historique n'est inventé.
Les `DEPRECATED_cleInterop*` des parents, copiés depuis la dernière adresse du lot,
sont omis pour le flux enrichi. La projection Mongo d’une BAL sans UUID déjà prise
en charge continue de lire les champs de compatibilité lorsque l’enrichissement est absent.
Les `DEPRECATED_id` existants restent inchangés.

## Démarrage

Utiliser les versions de Node.js et pnpm indiquées dans le manifeste racine. Fournir
explicitement `PG_URL`, `RABBITMQ_HOST`, `RABBITMQ_PORT`,
`RABBITMQ_USER`, `RABBITMQ_PASSWORD` et éventuellement `RABBITMQ_VHOST` (défaut `/`).
Aucun `.env` chargé par ce service. Construire Prisma et RabbitMQ avant le service :

```sh
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/target-key build
node apps/target-key/dist/index.js
```

La migration additive `0014_target_key_registry` est requise. Le transfert des codes
historiques et l'initialisation explicite des communes sont un chantier distinct,
obligatoire avant allocation en production. Le service ne les initialise jamais depuis
une BAL ; une commune absente/non initialisée bloque seulement son fallback.

## Reprises et limites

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
