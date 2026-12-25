# Merger BAL

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["Contributions"] --> B["merger"] -->|5 sur 5| C["BAL prête"]
  B <-->|En attente| G[("MongoDB")]
  style G fill:#64c886,stroke:#297a4a,color:#141d2e
  classDef etape fill:#c1a8ec,stroke:#7554ae,color:#141d2e
  classDef donnee fill:#edf0f5,stroke:#798aa1,color:#141d2e
  class B etape
  class A,C donnee
```

Si la réponse postale arrive en dernier, le service attend en conservant les quatre
autres dans MongoDB. Un doublon ne remplace jamais la réponse manquante.

Le merger associe les contributions de `beautifier`, `target-key`,
`old-district`, `postal-code` et `ban-district-admin` au même identifiant de dépôt et aux mêmes index de lignes. Il
publie `bal.ready` après réception des cinq contributions. En attendant, les
corps reçus sont conservés dans GridFS, puis acquittés dans RabbitMQ. Un
redémarrage ou une reprise par une autre instance conserve cette progression.
Le journal indique quels enrichisseurs sont encore attendus. Une contribution
invalide ou incompatible est transférée vers `ban.merger.quarantine.v1` avec
confirmation avant acquittement.

Même si chaque contribution tient dans RabbitMQ, leur fusion peut dépasser
128 Mio de JSON UTF-8. Dans ce cas, le merger ne publie pas `bal.ready`.
Il transfère la contribution déclenchante vers `ban.merger.quarantine.v1`
avec l’en-tête `merger-failure: ready-too-large`. L’acquittement attend
la confirmation du transfert. Si celui-ci échoue, la livraison est remise
en file après le délai de reprise.

Les cinq contributions restent dans GridFS et le dépôt reste `pending`.
Le nettoyage des publications terminées ne le supprime pas. Vérifier la
capacité du parcours avant de rejouer à l’identique la contribution sur
sa route d’origine. Un rejeu sans changement de capacité produirait le
même refus. Ne pas altérer les données sous le même identifiant.

Chaque enrichisseur possède ses champs. Le merger vérifie que les colonnes
source et les métadonnées métier concordent. Les lignes sont ordonnées par
index et le résultat est stable quel que soit l'ordre d'arrivée. L'horodatage
d'orchestration figurant dans certaines anciennes livraisons est ignoré lors
de la comparaison et de la fusion.

Le champ facultatif `ban_enrich_administrative_context` voyage **une fois
par Ban-ID de commune** dans `bal.ready`, sur la première ligne par ordre
d'index. Par exemple, pour trois lignes A, B, A, seules les deux premières
portent un contexte si les deux communes en ont un. Le writer le conserve
pour les lignes suivantes. Chaque ligne garde son code INSEE. La casse du
Ban-ID est sans effet. Une ligne sans Ban-ID ne reçoit pas de copie.
Deux contextes différents pour un même Ban-ID empêchent la publication.

Un bail MongoDB renouvelable coordonne les instances lors de la publication.
Après confirmation de `bal.ready`, le merger inscrit l'état publié avant
d'acquitter la dernière contribution. Si le processus s'arrête entre la
confirmation et l'inscription, la reprise peut republier le même contenu sous
le même identifiant. Le writer sait dédupliquer cette livraison.

## Configuration et stockage

Renseigner `MERGER_MONGO_URL` avec l'URI MongoDB et `MERGER_MONGO_DB` avec une
base réservée à l'état de fusion. Ajouter ces deux variables aux configurations
existantes avant le démarrage, y compris en production. Les modèles
`.env.example` et `.env.docker` fournissent des valeurs locales. Toutes les
instances qui partagent les mêmes files RabbitMQ doivent utiliser cette même
base MongoDB. Le service utilise
`balMergerDeposits` pour les reçus et le bucket GridFS
`balMergerContributions` pour les corps. La base du writer garde son rôle de
publication. Les paramètres RabbitMQ suivent la
[configuration du pipeline](../../RABBITMQ.md).

Après la publication confirmée, les corps rattachés au reçu sont supprimés.
Le reçu publié et les empreintes sont conservés pour identifier les doublons.
`MERGER_BODY_RETENTION_SECONDS` vaut `0` par défaut, ce qui rend les corps
éligibles immédiatement. Une valeur entière positive conserve les corps après
l'inscription de la publication, pendant la durée indiquée en secondes. Le
délai des reçus déjà planifiés reste celui enregistré. Pour un ancien reçu
publié sans échéance et dont le nettoyage reste à faire, le délai part de sa
première prise en charge. Configurer la même valeur sur les instances qui
partagent la base. Mettre à jour toutes ces instances avant d'activer une
durée positive.

Le merger balaie les reçus publiés au démarrage puis cinq minutes après chaque
passage. Un passage prend au plus 25 reçus à nettoyer. Le compte MongoDB doit
autoriser la création de l'index de recherche au démarrage et le nettoyage du
bucket. Une réservation par reçu coordonne les instances. Après un échec ou un
arrêt, l'échéance initiale est conservée et le nettoyage peut reprendre après
cinq minutes, y compris si une redélivrance concordante arrive à ce moment.
Les logs agrègent les suppressions réussies et échouées, le nombre de reçus
planifiés en retard (comptage plafonné à 100) et l'âge du plus ancien retard.
Les corps et les identifiants de dépôt sont absents de ces diagnostics.

Les contributions en attente restent disponibles jusqu'à leur complétion ou une
intervention d'exploitation. Une interruption pendant un transfert GridFS peut
laisser des fragments sans reçu. Leur inspection et leur retrait relèvent d'une
opération explicite sur le bucket du merger. Le statut des dépôts en attente
est lisible dans `balMergerDeposits` via le champ `status` et les clés de
`contributions`.

Les versions du merger qui publient encore des résultats partiels doivent
être arrêtées avant d'introduire la version complète sur la même file.

## Repérer une BAL bloquée

Le reçu MongoDB reste `pending`. Son champ `blockage` permet de distinguer deux cas.

- `missing-contributions` indique une attente prolongée, sans conclure que
  l’enrichisseur a définitivement échoué. Vérifier les clés de `contributions`
  et les files des services absents. Seule une nouvelle contribution relance le
  délai et efface le signalement. Un doublon ne change rien.
- `ready-too-large` indique que les cinq contributions sont présentes mais que
  le message final dépasse la limite. Le diagnostic est enregistré dès le refus,
  avant le transfert en quarantaine. Le rejeu conserve le même diagnostic
  jusqu’à une publication réussie.

`MERGER_STALL_SECONDS` vaut 3600 par défaut, en secondes depuis la dernière
progression (entier de 1 à 2147483647). Le contrôle s’exécute au démarrage
puis toutes les cinq minutes après la fin du précédent, par lots de 25.
Un ancien reçu incomplet sans date bénéficie du délai entier à partir de
sa découverte. Les anciens reçus complets sans motif connu restent à examiner
manuellement. Sans aucune contribution reçue, le merger ne connaît pas le dépôt.

Dans `mongosh`, après vérification de la base du merger, compter les blocages
sans afficher les identifiants ni les corps de BAL.

```js
db.balMergerDeposits.aggregate([
  { $match: { status: 'pending', blockage: { $exists: true } } },
  { $group: { _id: '$blockage.reason', nombre: { $sum: 1 }, depuis: { $min: '$blockage.since' } } }
])
```

Un signalement ne publie rien vers le writer et ne supprime aucun fichier.
Après diagnostic, rétablir l’enrichisseur ou traiter la cause du dépassement
avant un rejeu contrôlé. Aucun abandon automatique.

### Avertir l’exploitation

La détection fonctionne seule. Par défaut (`BAN_REPORT_ENABLED` absent ou à
`0`), le merger conserve les diagnostics sans envoyer d’alerte. Pour activer
l’envoi, démarrer le collecteur `ban-report` et définir `BAN_REPORT_ENABLED=1`
dans **le processus merger**. Utiliser le même courtier et le vhost `/`.
L’échange topic durable est `ban.report.events` par défaut. Si nécessaire,
`BAN_REPORT_NAMESPACE` remplace le préfixe `ban.report` et `BAN_REPORT_EXCHANGE`
remplace le nom complet. Seuls les abonnements globaux correspondant au niveau
de l’alerte peuvent recevoir ces événements sans commune.

À chaque contrôle, jusqu’à 25 blocages encore présents peuvent être signalés.
Sur la clé `report.event.v1`, le merger publie un événement persistant sans
adresse, identifiant de dépôt ni révision fictive.

| Type | Niveau | Contenu du message |
| --- | --- | --- |
| `merger.missing-contributions` | `warning` | Noms des services attendus |
| `merger.ready-too-large` | `error` | Dépassement de la taille autorisée |

`blockage.eventId` et `blockage.since` restent stables pour dédupliquer les
reprises. Le champ `reportedAt` indique la confirmation du routage RabbitMQ,
sans garantir la réception du webhook. En cas d’échec, le cycle d’envoi
s’arrête et la réservation `retryAt` expire après cinq minutes. L’alerte est
retentée si le blocage persiste. Un envoi en cours peut encore arriver après
la résolution. Une confirmation tardive ne recrée jamais le diagnostic.

## Transition du contexte administratif

Passer du contexte répété au contexte unique change l'empreinte du message
pour une même BAL. Ne pas mélanger ces versions du merger. Avant la bascule
comme avant un retour arrière :

1. Suspendre les dépôts. Laisser les services en place terminer les traitements.
   Vérifier dans RabbitMQ que les files du parcours BAL, y compris les reprises
   du writer et des enrichisseurs, ont zéro message `Ready` et `Unacked`.
2. Dans la base MongoDB du merger, vérifier que
   `db.balMergerDeposits.countDocuments({status: 'pending'})` vaut zéro.
   Traiter les quarantaines avec la version d'origine. Si la vidange est
   bloquée, maintenir les dépôts suspendus. Ne purger ni files ni reçus.
3. Arrêter toutes les instances du merger puis démarrer la même version
   partout. Les liaisons RabbitMQ restent identiques. Vérifier la publication
   d'un nouveau dépôt fictif avant de rouvrir les entrées.

Une reprise du writer doit conserver son message original. Reconstituer
un autre format sous le même identifiant provoque un refus.

## Contrôles automatisés

Depuis la racine du dépôt, `pnpm --filter @ban/merger test` vérifie la fusion,
les doublons et les échecs de confirmation avec un broker simulé. La suite
MongoDB ci-dessous utilise une base temporaire, qu'elle crée et supprime.
Le serveur doit être une instance locale dédiée au test sur un port loopback
non standard. Remplacer `<port-mongo>` par ce port.

```sh
export MERGER_TEST_MONGO_URL='mongodb://127.0.0.1:<port-mongo>'
RUN_BAN_MERGER_MONGO_TESTS=1 pnpm exec vitest run apps/merger/tests/mongoStore.integration.test.ts
```

## Recette manuelle proposée

Dans deux terminaux à la racine et un client RabbitMQ connecté au **broker
jetable** de la recette, prévoir une base MongoDB dédiée et un utilisateur
RabbitMQ fictif. Dans le client, créer la file d'observation
`ban.merger.recette-ready` et la lier à `ban.pipeline` avec la clé `bal.ready`.
Ce binding permet au broker de confirmer le routage de la publication.

Dans chaque terminal, renseigner les mêmes variables `RABBITMQ_HOST`,
`RABBITMQ_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`, `MERGER_MONGO_URL`
et `MERGER_MONGO_DB` avec les destinations dédiées. Compiler, puis lancer un
processus dans le premier terminal. La compilation crée le dossier
`apps/merger/dist`.

```sh
pnpm --filter @ban/rabbitmq build
pnpm --filter @ban/merger build
node apps/merger/dist/index.js
```

Ces contributions simplifiées servent à observer la fusion seule. Ne pas
connecter de writer à ce broker. Dans le client RabbitMQ, publier les corps JSON suivants sur `ban.pipeline`,
en indiquant le type `application/json` et la persistance du message.

| Clé de routage | Corps |
| --- | --- |
| `bal.enriched.beautifier` | `{"id":"recette-fusion-fictive","rows":[{"__balRowIndex":0,"voie_nom":"Voie fictive","ban_enrich_beautified_suffixe":"bis"}]}` |
| `bal.enriched.target-key` | `{"id":"recette-fusion-fictive","rows":[{"__balRowIndex":0,"voie_nom":"Voie fictive","ban_enrich_ban_target_keys_address":["clé fictive"]}]}` |
| `bal.enriched.old-district` | `{"id":"recette-fusion-fictive","rows":[{"__balRowIndex":0,"voie_nom":"Voie fictive","ban_enrich_old_district_name":"Origine fictive"}]}` |
| `bal.enriched.postal-code` | `{"id":"recette-fusion-fictive","rows":[{"__balRowIndex":0,"voie_nom":"Voie fictive","ban_enrich_postal":{"code":"96001"}}]}` |
| `bal.enriched.ban-district-admin` | `{"id":"recette-fusion-fictive","rows":[{"__balRowIndex":0,"voie_nom":"Voie fictive"}]}` |

1. Publier les deux premières contributions. Vérifier leurs acquittements,
   l'état en attente des contributions suivantes et l'absence de message dans la file
   d'observation.
2. Arrêter le premier processus, démarrer l'exécutable dans le second
   terminal, puis publier les contributions restantes. Vérifier que la file
   d'observation reçoit un seul message avec les quatre champs enrichis.
   La cinquième réponse est nécessaire même sans contexte administratif.
3. Relire le message d'observation puis republier une contribution
   identique. Vérifier l'acquittement et l'absence d'une nouvelle publication.
4. Republier une contribution du même dépôt avec un libellé source modifié.
   Vérifier un transfert vers `ban.merger.quarantine.v1` et aucune nouvelle
   publication.
5. Répéter avec un nouvel identifiant de dépôt. Pour les cinq contributions,
   donner à la ligne le champ `"id_ban_commune":"abc"` et la dupliquer avec
   l’index 1. Dans la seule contribution administrative, ajouter à la seconde
   ligne `"ban_enrich_administrative_context":{"revision":1}`. Dans la file
   d’observation, vérifier que les deux lignes sont présentes et que seule
   la première porte le contexte. Ce contexte simplifié sert au merger seul.
6. Arrêter les processus restants. Supprimer le broker et la base MongoDB
   jetables créés pour cette recette.
