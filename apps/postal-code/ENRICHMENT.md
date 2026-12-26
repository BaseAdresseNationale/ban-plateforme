# Enrichissement postal des BAL

`postal-code` reçoit `bal.enriched.ban-district-admin`, appelle sa consultation existante, puis publie
`bal.enriched.postal-code`. Les accès SQL et règles postales restent dans ce service.
Les routes HTTP et leurs contrats [OpenAPI](openapi.yaml) ne changent pas.

Le mot « worker » désigne ici le processus d’enrichissement postal qui écoute la
file RabbitMQ. Le service `merger` assemble les contributions de plusieurs services.
Le [schéma du service](README.md) détaille leurs rôles.

## Démarrer le worker

Depuis un terminal à la racine du worktree, avec Node.js et pnpm aux versions du
[manifeste](../../package.json), installer les dépendances figées puis générer le client
Prisma et construire les packages selon le [README général](../../README.md).

Avant lancement, fournir explicitement `PG_URL`, `RABBITMQ_HOST`, `RABBITMQ_PORT`,
`RABBITMQ_USER` et `RABBITMQ_PASSWORD`. La base PostgreSQL doit contenir la migration
`0012_postal_reference` et un référentiel postal alimenté selon [IMPORT.md](IMPORT.md).
Le nom de la base doit figurer dans `PG_URL`. La destination du pool partagé est contrôlée
contre cette URL. Le worker ne charge aucun
`.env`, ne migre rien et ne télécharge aucun fichier. Le token HTTP n'est pas nécessaire.

Par défaut, le transport sans chiffrement `amqp` est limité à la boucle locale
(`localhost`, `127.0.0.0/8`, `::1`). Sur un réseau Compose privé de confiance,
le lanceur peut réserver `POSTAL_CODE_DOCKER_AMQP=1` au consommateur postal.
Cette exception accepte uniquement le nom exact `rabbitmq` sur le port interne
`5672`. Réserver ce nom au courtier du projet. Les identifiants circulent en clair
sur ce réseau. Ne pas activer cette exception dans un fichier partagé.

Pour tout autre courtier distant, indiquez `POSTAL_CODE_AMQP_PROTOCOL=amqps`,
le nom DNS couvert par le certificat dans `RABBITMQ_HOST` et le port TLS dans
`RABBITMQ_PORT` (souvent 5671). Node.js doit reconnaître l’autorité du certificat.
Le service refuse tout autre protocole avant de se connecter.

Fournir la même valeur de `POSTAL_CODE_TOLERANCE_METERS` au worker et au serveur HTTP.
Elle vaut 10 mètres par défaut. Zéro conserve l’inclusion stricte. La recherche par
commune seule ne dépend pas de cette variable.

`RABBITMQ_VHOST` vaut `/` par défaut. `POSTAL_CODE_RETRY_DELAY_MS`, entier strictement
positif, vaut `30000` ; il configure le TTL de la file de reprise. Conserver la même
valeur pour les processus partageant une topologie déjà déclarée : RabbitMQ refuse une
redéclaration incompatible. Employer un broker/vhost et des files dédiés pour les essais.

```sh
# Construction des dépendances du worker
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/prisma-client build
# Démarrage du processus postal avec les variables explicites du terminal
pnpm --filter @ban/postal-code worker
```

Attendre `[postal-code] ready`. `Ctrl+C` ferme le broker et le pool du processus.
Le worker reste distinct du serveur HTTP ; les deux peuvent être lancés séparément.

## Contrat et acheminement

L'enveloppe conserve `id`, `meta`, `rows` et les propriétés additionnelles. Chaque ligne
requiert un `__balRowIndex` entier positif ou nul, unique dans le message. Les paramètres
postaux réutilisent la validation de la consultation. Le code commune est obligatoire
pour une BAL. Les espaces externes sont retirés pour la recherche seule. Deux cellules
de coordonnées vides ou absentes déclenchent la recherche communale. Une position WGS84
partielle est invalide et zéro est une coordonnée valide.

Les nombres JSON finis sont contrôlés directement, y compris les très petites
coordonnées. Les chaînes CSV suivent le format décimal de la consultation.
Une transaction PostgreSQL en lecture seule conserve la même version des données
pour toutes les lignes d’une BAL. Elle se termine avant la publication RabbitMQ.
Une nouvelle tentative peut lire une version plus récente.

Le processus attend par défaut au plus 5 secondes pour obtenir une connexion et
30 secondes par requête PostgreSQL. Cette limite s’applique à chaque requête,
indépendamment du nombre de lignes de la BAL. En cas de dépassement ou de perte
de la connexion, le service écarte le client défaillant et suit la procédure de
reprise technique décrite ci-dessous.

Chaque ligne reçoit `ban_enrich_postal` :

```json
{
  "status": "matched",
  "codes": ["96001"],
  "labels": {"96001": "COMMUNE FICTIVE"}
}
```

- `matched` conserve tous les codes et leurs libellés appariés. Sans position, une
  recherche communale peut légitimement retourner plusieurs codes.
- `not-found` correspond à une consultation sans résultat ; codes et libellés restent vides.
- `ambiguous` correspond aux contours concurrents ou aux libellés incompatibles ; aucun
  code arbitraire n'est choisi.
- Une référence absente/incomplète ou une panne SQL reste une erreur technique. Aucun
  message d'enrichissement réussi n'est publié, même si les premières lignes ont réussi.

Les lignes multiposition restent distinctes jusqu'au writer. Son mapper réunit les codes
et libellés par objet BAN dans `meta.laPoste` : `codePostal` est un tableau plat trié,
`libellesAcheminement` garde les paires et `libelleAcheminement` vaut le libellé du seul
code, sinon `null`. `statuses` conserve les états rencontrés sur toutes les positions.
Le writer refuse avant écriture les statuts invalides, les codes répétés dans une même
contribution et les libellés contradictoires. Ces erreurs sont définitives.
Les clés UUID BAN, clés de ciblage et clés d'interopérabilité ne sont pas modifiées.

Pour les dépôts historiques sans contribution structurée, le writer conserve
la projection antérieure, y compris la forme de `codePostal` produite à partir de
`ban_enrich_code_postal`. Une colonne CSV textuelle nommée `ban_enrich_postal`
ne devient jamais une contribution. Dès qu’une contribution structurée est présente,
toutes les lignes matérialisées doivent en fournir une valide. Les adresses incluent
le toponyme avec son agrégat postal final.

Le worker écoute `bal.enriched.ban-district-admin` après le contrôle du code INSEE. Le merger attend
sa contribution et celle du contexte administratif avec les trois autres résultats.

## Erreurs et reprises

Les publications sont persistantes, obligatoirement routées et confirmées par le broker.
Le consumer acquitte l'entrée seulement après cette confirmation. Une panne technique
est republiée dans `ban.postal-code.retry` avec le compteur `postal-code-attempts`.
Après son TTL, RabbitMQ la redirige uniquement vers `ban.postal-code` ; elle ne repart pas
vers tous les enrichisseurs. Trois reprises sont autorisées.

La file de reprise est créée en quorum, avec transfert au moins une fois et rejet des
nouvelles publications en cas de saturation. Si la destination est indisponible après
expiration, RabbitMQ conserve le message jusqu’à confirmation du retour. Une livraison
répétée reste possible. Configuration vérifiée avec RabbitMQ 3.13 et `stream_queue` actif.
Une ancienne file classique de même nom empêche la redéclaration. En recette, utiliser
un vhost jetable neuf. Pour une transition, suspendre les nouveaux dépôts et laisser
les workers vider les files d’entrée et de reprise. Après arrêt des workers, vérifier
les compteurs prêts et non acquittés à zéro avant toute recréation de la seule file
de reprise. Ne pas purger les messages en attente.

Une entrée invalide, ou une panne après épuisement des reprises, est conservée dans
`ban.postal-code.dead-letter` sous `{reason, original}`. Sa publication est également
confirmée avant acquittement. Si même cette publication échoue, l'original est rejeté
avec remise en file et délai, sans succès fictif. Les logs donnent seulement un événement
technique, jamais le message complet ou une URI de connexion.

Un message JSON illisible est placé dans la même quarantaine avec le motif
`invalid-content`. Le champ `originalBase64` conserve les octets reçus, sans les
journaliser. Restreindre l’accès à cette file et vérifier le contenu avant toute
intervention. Ce format nécessite un décodage et une correction avant réémission.
Si le transfert échoue, l’entrée est remise en file. Une perte de connexion
PostgreSQL au repos signale `idle-connection-lost` et le pool écarte le client.

Une livraison répétée peut republier le même résultat : ce service n'écrit pas d'objet
BAN et ne promet pas une livraison exactement une fois. Après réparation du référentiel,
après vérification de la révision, un opérateur peut renvoyer le contenu de
`original` dans la seule file `ban.postal-code` via l’échange par défaut.
Republier sur `bal.parsed` relancerait les cinq enrichisseurs. Aucun rejeu automatique
des messages mis en quarantaine n'est ajouté ici.

## Recette humaine sans service

**Statut : exécutée le 5 décembre 2026 sous Node.js 24.11.1 et pnpm 10.12.4.**
Dans un terminal à la racine du worktree, cette recette
utilise les fonctions réelles du lookup, de l'enrichissement et du mapper, avec des
références fictives en mémoire. Elle n'ouvre ni port ni connexion. Le worker réseau est
qualifié séparément par l'intégration automatisée ci-dessous.

Après installation des dépendances figées et construction de `@ban/rabbitmq`, exécuter
ce bloc. Il ne crée aucun fichier et n'a donc aucun nettoyage à effectuer.

```sh
# Consultation et mapping d'une adresse fictive puis d'une commune absente
node --import tsx --input-type=module <<'JS'
import { createPostalLookup } from './apps/postal-code/src/lookup.ts'
import { createPostalEnricher } from './apps/postal-code/src/enrichment.ts'
import { getBanObjectsFromBalRows } from './apps/ban-core-writer/src/helper.ts'
const lookup = createPostalLookup(async ({ inseeCom }) => ({
  available: true,
  matches: inseeCom === '96001' ? [{code: '96001', label: 'COMMUNE FICTIVE'}] : []
}))
const enrich = createPostalEnricher(lookup)
const row = { __balRowIndex: 0, commune_insee: '96001', commune_nom: 'Commune fictive',
  id_ban_commune: '00000000-0000-4000-8000-000000096001',
  id_ban_toponyme: '00000000-0000-4000-8000-000000096002',
  id_ban_adresse: '00000000-0000-4000-8000-000000096003',
  voie_nom: 'Voie fictive', numero: '12', long: 2, lat: 46 }
const ready = await enrich({id: 'recette-postale-fictive', rows: [row]})
const objects = getBanObjectsFromBalRows(ready.rows, 'fra')
console.log(JSON.stringify(objects.addresses[row.id_ban_adresse].meta.laPoste, null, 2))
const absent = await enrich({id: 'recette-postale-absente', rows: [{...row, commune_insee: '96099'}]})
console.log(JSON.stringify(absent.rows[0].ban_enrich_postal))
try {
  await enrich({id: 'recette-postale-invalide', rows: [{...row, lat: undefined}]})
} catch (error) { console.log(error.name) }
JS
```

Attendre d'abord `codePostal: ["96001"]`, le libellé `COMMUNE FICTIVE` et
`statuses: ["matched"]`. Le second résultat contient `status: "not-found"`, `codes: []`
et `labels: {}`. Le cas d'erreur affiche `InvalidPostalMessage` ; il ne donne pas une
absence de résultat. Pour essayer une panne, remplacer `available: true` par `false` :
le bloc doit s'arrêter sur `Postal references are unavailable`.

## Tests automatisés

Depuis un terminal à la racine, dépendances et packages préparés :

```sh
# Unités postales et contrats sans services métier
pnpm --filter @ban/postal-code test
# Contrats du mapper writer et des confirmations broker
pnpm --filter @ban/ban-core-writer test
pnpm --filter @ban/rabbitmq test
# Intégration opt-in sur PostGIS et RabbitMQ jetables créés par le harnais
pnpm --filter @ban/postal-code test:pipeline
```

La dernière commande exige un Docker local via socket Unix et les images **déjà locales**
`postgis/postgis:17-3.4` et `rabbitmq:3.13-management` ; elle ne télécharge rien. Elle crée
deux conteneurs nommés `ban-postal-pipeline-test-<aléa>-pg` et `...-rabbit`, avec label,
stockage tmpfs et ports loopback automatiques. Elle vérifie identité Docker, nom, image,
label et base effective avant écriture ; elle ferme les processus et supprime uniquement
ces conteneurs par ID après vérification. Aucun service partagé ni `.env` utilisateur.

Ce test transversal est justifié par les raccordements entre référentiel SQL, worker
RabbitMQ réel et mapper writer. Cinq scénarios vérifient le parcours nominal et son
rejeu, la tolérance configurée à 5 mètres sans serveur HTTP, la distinction entre absence
et ambiguïté, puis une erreur technique, trois reprises TTL, la quarantaine et le
rejeu explicite après correction d'une référence fictive, et enfin le retour d’une
reprise expirée lorsque la file de destination est créée tardivement. Le harnais réduit
le TTL à 50 ms et le délai de réessai interne du broker jetable à une seconde pour ce
dernier contrôle. Les tests de consommation et
de publication simulés couvrent aussi les messages non routables, l'échec des reprises,
la perte de confirmation et l'erreur d'acquittement. Sans activation explicite
`RUN_POSTAL_PIPELINE_TESTS=1`, ce harnais reste ignoré ; le script `test:pipeline` l'active.

## Limites et provenance

Référence historique lue sans changer son checkout : BAN `origin/master` à `a4734617`.
Le chemin BAN/ID-Fix calcule le code communal Datanova unique, puis les contours avec un
tampon d'adresse de 10 m, puis son repli DGFIP/`codes-postaux`. Compose consulte directement
`codes-postaux` par commune, voie FANTOIR, numéro et suffixe. Le worker privilégie les
contours contenant strictement le point. En leur absence, il recherche les zones à proximité sur le sphéroïde
WGS84. Il conserve le filtre communal et ne choisit pas entre des codes concurrents.
Aucune gestion multicouche, correction historique ou alimentation réelle n'est introduite.

Le test transversal s'arrête aux objets remis à l'enregistrement, sans utiliser les
fonctions `recovery` comme raccourci de persistance. Les exports FULL/DIFF v0.4 restent
inchangés et ne reçoivent aucun nouveau champ postal dans ce lot.

### Résultats de qualification du 5 décembre 2026

Sous Node.js 24.11.1 et pnpm 10.12.4 : installation figée hors ligne, génération Prisma
sur URL fictive sans connexion et compilation de tous les projets réussies. La suite
ordinaire complète compte 522 tests réussis et 33 intégrations optionnelles ignorées ;
les vérifications finales ciblées ajoutent le contrôle de l'entrée RabbitMQ pure et
quatre refus de contrat postal. Le parcours PostGIS/RabbitMQ décrit ci-dessus réussit
ses trois scénarios et a nettoyé ses deux conteneurs. La recette humaine sans service,
y compris variante référence indisponible, a été exécutée avec les résultats attendus.

La référence avant modifications avait 207 tests postaux réussis et 29 ignorés ; la suite
CLI ne pouvait pas être collectée avant génération/construction du package Prisma dans
ce worktree neuf. Après préparation et modifications, les 272 tests postaux passent.
Les intégrations postales `test:postgres` n’ont pas été relancées lors de cette qualification ;
le nouveau harnais teste le chemin postal effectif mais n'est pas une validation complète
des routes d'administration et de l'import. Aucune persistance Mongo cohérente n'est
annoncée ici. Biome conserve uniquement les avertissements `any` hérités du mapper writer.
