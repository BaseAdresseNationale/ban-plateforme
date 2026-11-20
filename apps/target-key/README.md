# target-key

Ce service enrichit les lignes BAL normalisées avec leurs clés de ciblage avant
publication sur RabbitMQ. Les libellés internes `voie_nom` sont déjà adaptés par
bal-parser, quel que soit le format CSV d'origine.

La clé d'interopérabilité dépréciée conserve la composition historique lorsque
le code commune, `id_voie` et le numéro sont disponibles, avec le suffixe normalisé.
Sinon, une `cle_interop` fournie est conservée. Quand ces informations manquent,
notamment sur une BAL 1.5, aucune clé legacy n'est inventée à partir de valeurs
`undefined`. Les clés de ciblage habituelles restent calculées.

Depuis la racine du dépôt, après installation des dépendances verrouillées et
compilation des packages utilisés :

```sh
pnpm --filter @ban/target-key test
pnpm --filter @ban/target-key build
pnpm --filter @ban/target-key typecheck
```

Les tests ne nécessitent ni broker ni base de données. Le démarrage réel utilise
la configuration du [guide RabbitMQ](../../RABBITMQ.md).

## Clés et registre

Les fonctions de préparation et le registre PostgreSQL peuvent être testés séparément avec `RUN_TARGET_KEY_POSTGRES_TESTS=1 pnpm --filter @ban/target-key test:postgres` sur Docker local. Le consommateur actuel conserve son comportement.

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
