# target-key

Enrichit `bal.parsed` avant écriture BAN et publie `bal.enriched.target-key`.
Les clés de ciblage existantes restent inchangées. Le registre PostgreSQL `target_key`
conserve les codes de voie ; aucune lecture des objets BAN ou recherche FANTOIR.

## Clés et registre

- `cle_interop` reste la source brute. Une clé BAL prise en charge, conforme et non `x…`
  est redistribuée exactement dans `ban_enrich_retained_cle_interop`.
- Si la ligne porte un numéro sans clé permanente valide, le service calcule
  `ban_enrich_deprecated_cle_interop` avec le code conservé ou un pseudo-code BAN
  historique de six caractères. La sélection utilise ce calcul.
