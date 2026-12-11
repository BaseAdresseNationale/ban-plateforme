# Exceptions de transfert d’identifiants

Le registre `district_admin.authorized_cog` est une liste d’exceptions à certaines restrictions
de transfert d’identifiants BAN entre communes. Ce n’est ni le référentiel officiel du COG, ni
une autorisation utilisateur. Son ajout ne crée aucune commune BAN et n’en corrige aucune.
Le stockage PostgreSQL remplace le registre Mongo historique ; aucun import n’est automatique.

## Consulter

Le serveur administratif expose une interface interne, protégée par un jeton de service.
`ban-core-api` expose les anciennes URL et transmet uniquement les opérations prévues.
Les lectures publiques restent anonymes ; le jeton interne ne doit pas parvenir aux clients.

| Interface publique | Interface interne | Résultat |
|---|---|---|
| `GET /api/district/authorized/cogs` | `GET /internal/district/authorized/cogs` | Liste triée des codes |
| `GET /api/district/authorized/cogs/:cog` | `GET /internal/district/authorized/cogs/:cog` | `{cog,isAuthorized}` |

La réponse conserve l’enveloppe `{date,status,message,response}`. Un code absent ou non officiel
renvoie `isAuthorized:false`, sans création ni rapprochement de commune. Une erreur interne
est une réponse générique `500`, sans SQL ou configuration. Le contrat [OpenAPI](../openapi.yaml)
décrit le serveur interne ; celui de l’API publique est conservé auprès de sa façade.

## Configuration et lancement

Dans un terminal à la racine du worktree, utiliser les versions des manifestes et construire
les packages selon le README du projet. Les variables doivent être fournies explicitement :
aucun `.env` personnel n’est chargé par le point d’entrée. Le fichier `.env.example` est un
modèle fictif, pas une configuration opérationnelle.

| Variable | Composant | Effet |
|---|---|---|
| `PG_URL` | Serveur administratif | Base dédiée explicitement sélectionnée |
| `DISTRICT_ADMIN_INTERNAL_TOKEN` | Serveur et API | Même secret interne, de 32 à 128 caractères ASCII `A-Z a-z 0-9 _ -` |
| `DISTRICT_ADMIN_HTTP_HOST` | Serveur | Loopback `127.0.0.1` par défaut |
| `DISTRICT_ADMIN_HTTP_PORT` | Serveur | Port libre automatique par défaut (`0`) |
| `DISTRICT_ADMIN_INTERNAL_URL` | API | Origine HTTP(S) fixe, sans chemin, identifiants, query ou fragment |

La migration additive `0018_district_transfer_exceptions` doit être appliquée par le runner
Prisma sur une base dédiée vérifiée. Le serveur ne migre pas au démarrage. Le rôle de service
requiert `USAGE` sur `district_admin`, `SELECT` sur `authorized_cog` ; les droits d’écriture seront
nécessaires pour l’administration. Aucun droit de modification des objets BAN n’est nécessaire.

```sh
# Compilation des dépendances internes préparées et du composant
pnpm --filter @ban/prisma-client build
pnpm --filter @ban/ban-district-admin build
# Démarrage explicite sur une base de test dédiée
PG_URL='<URL de la base de test dédiée>' \
DISTRICT_ADMIN_INTERNAL_TOKEN='test-only-internal-token-0000000000000000' \
pnpm --filter @ban/ban-district-admin http
```

Le serveur affiche son adresse loopback et son port. Pour connecter `ban-core-api`, fournir
cette origine et le même jeton interne dans son environnement avant son démarrage. Sans ces deux
variables, les routes d’exceptions ne sont pas activées ; une configuration partielle bloque
le démarrage. Les autres routes ne sont pas réinterprétées comme un proxy libre.

Le client HTTP refuse les redirections, borne chaque appel à cinq secondes et la réponse à
2 Mio. Il ne réessaie pas automatiquement. Le pool PostgreSQL est celui de `@ban/prisma-client` ;
sa fermeture appartient au serveur lors de l’arrêt.

## Recette humaine

Parcours proposé, non exécuté : après migration sur une base de test neuve, la liste est vide.
Dans un second terminal à la racine du worktree, remplacer vous-même `PORT_AFFICHE` par le port
du serveur administratif. Conserver le même jeton fictif que dans le premier terminal.

```sh
# Consultation du registre neuf avec le jeton interne de recette
curl --include \
  --header 'Authorization: Token test-only-internal-token-0000000000000000' \
  'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs'
# Vérification du refus de l’accès interne sans jeton
curl --include 'http://127.0.0.1:PORT_AFFICHE/internal/district/authorized/cogs'
```

Attendre respectivement `200` avec `response:[]`, puis `401`. Après lancement de l’API avec
les variables internes, son URL publique `/api/district/authorized/cogs` donne la même liste
sans jeton client. Un code fictif absent `96001` donne `isAuthorized:false`.

Pour terminer, arrêter les seuls processus lancés pour la recette ; retirer uniquement les
ressources de base de test identifiées par leur propre procédure de création. Aucun script
de nettoyage global ne doit être utilisé.
