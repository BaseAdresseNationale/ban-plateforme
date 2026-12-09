# Merger BAL

Le service rassemble les enrichissements d'une BAL et publie le résultat complet,
ou un résultat partiel lorsque son délai d'attente expire.

Un échec de publication partielle reste fatal (`process.exit(1)`). Le diagnostic
contient un code de transport connu (`EAI_AGAIN`, `ECONNREFUSED`, `ECONNRESET`,
`ENOTFOUND`, `EPIPE`, `ETIMEDOUT`), ou `UNKNOWN`. Le message et la pile de l'erreur,
ainsi que l'identifiant de la BAL, sont exclus de ce diagnostic.

Depuis la racine du dépôt, `pnpm --filter @ban/merger test` vérifie les publications
et les échecs avec un broker simulé et des horloges virtuelles, sans connexion réseau.
