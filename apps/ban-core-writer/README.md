# Écriture des BAL

[Parcours complet de la BAL](../../README.md#parcours-dun-fichier-bal)

```mermaid
flowchart LR
  A["BAL prête"] --> B["ban-core-writer"]
  B -->|Avec identifiants| C[("PostgreSQL")] -->|Puis| D[("MongoDB")]
  B -->|Repli autorisé| D
  classDef etape fill:#70acec,stroke:#356ba6,color:#141d2e
  classDef stockage fill:#64c886,stroke:#297a4a,color:#141d2e
  class B etape
  class C,D stockage
  style A fill:#edf0f5,stroke:#798aa1,color:#141d2e
```

Le writer vérifie les communes avant d’enregistrer le dépôt. Par exemple, `0` reste
un numéro et `99999` désigne une voie ou un lieu-dit sans créer d’adresse.

## Contexte administratif

Le writer consomme `district.administrative-context.updated` sur une file durable distincte et
conserve le contexte complet dans `administrativeContexts` (`_id = districtId`, `revision`).
Il ne consulte pas directement `district_admin.context` ou une source administrative externe.
Les mises à jour conditionnelles empêchent une révision ancienne de remplacer une révision
supérieure. Dans `bal.ready`, la première ligne de chaque Ban-ID communal peut
porter `ban_enrich_administrative_context`. Le writer conserve ce contexte
pour les lignes suivantes de la commune, y compris les références imbriquées.
Même en repli, le writer retrouve ce contexte par Ban-ID communal lorsque
deux communes partagent un code INSEE. Le Ban-ID reste interne au traitement.
Il lit aussi les messages qui répètent le contexte. Respecter la
[procédure de bascule du merger](../merger/README.md#transition-du-contexte-administratif)
pour préserver les empreintes des dépôts en cours.

Le merger attend cinq contributions après
`bal.parsed`. Sans Ban-ID de commune, le service administratif renvoie la ligne
sans contexte. Avec un identifiant, il transmet le code de la commune
active en base. Il omet tout contexte absent ou périmé.

Le writer vérifie sous verrou que la commune existe, reste active et porte
le code utilisé pour les enrichissements. Cette vérification protège la
première écriture. Une fois la transaction métier validée, une reprise
MongoDB réutilise les valeurs du dépôt sans relancer les enrichisseurs.
La BAL ne crée pas de commune et ne remplace jamais ses métadonnées INSEE.
Les communes identifiées doivent donc être initialisées avant le premier dépôt.
En repli Mongo sans cycle de vie, les documents publiés gardent le contexte administratif
et sa provenance, sans `districtId`, y compris dans les références imbriquées. Le cache source
reste distinct et conserve son identifiant pour les mises à jour.
Les exports FULL/DIFF v0.4 conservent leurs représentations.

Le writer confirme le stockage Mongo avant d’appeler `onContextUpdated`, puis acquitte le
message. Avec `LOOKUP_ENABLED=1`, le consommateur Lookup utilise ce callback pour
reconstruire la publication à partir de la BAL active, y compris au rejeu d’un doublon.
Sans ce raccordement, le callback par défaut ne modifie aucune publication.
Après trois reprises différées, les erreurs techniques conduisent en quarantaine.
Si le transfert échoue, le message original reste réessayable.
Le [rattrapage administratif](src/lookup/publication.md#rattrapage-administratif)
reprend automatiquement les révisions restées en attente, même après une période
sans Lookup. Une commande permet aussi le diagnostic et la reconstruction ciblée.
Si le code INSEE change, une nouvelle BAL est nécessaire pour recalculer les
clés et les données postales. La publication précédente reste visible jusque-là.
En cas de perte du cache Mongo, suivre la [procédure de rediffusion](../ban-district-admin/README.md#diagnostiquer-une-livraison-en-attente).

Depuis la racine du worktree, avec Node.js/pnpm du manifeste, packages construits et infrastructure
**dédiée** déjà vérifiée :

```sh
# Compilation du writer après génération Prisma et construction des packages
pnpm --filter @ban/ban-core-writer build
# Démarrage du writer sur les destinations explicites de la recette
node apps/ban-core-writer/dist/index.js
```

Pour la recette, fournissez dans le terminal de lancement `PG_URL`, les variables `PG_*`,
`MONGO_DB`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER` et `RABBITMQ_PASSWORD`.
Le writer utilise en priorité `MONGO_URI` si elle est renseignée, même lorsque Lookup
est désactivé. À défaut, il construit la connexion à partir de `MONGO_HOST`, du port
`MONGO_PORT` ou des identifiants configurés pour une connexion SRV. La base sélectionnée
reste `MONGO_DB`. Vérifiez la destination effective avant tout lancement.
Pour une URI simple, le writer refuse un hôte ou un port distinct des paramètres
séparés. Une URI SRV ou multi-hôtes décrit seule les serveurs. Le consommateur
Lookup autonome suit les mêmes règles et accepte une URI et un nom de base seuls.

Avec Lookup actif, le cache administratif utilise des lectures sur le primaire et
des écritures confirmées à la majorité. Le writer écoute les dépôts sans attendre
le démarrage du consommateur Lookup. Le relais démarre seulement quand celui-ci
est prêt. En cas d'échec, trois nouveaux essais sont espacés de trente secondes.
Après `lookup-startup-blocked`, corriger la configuration puis redémarrer le
writer. Pendant ce temps, les demandes s'accumulent dans le relais PostgreSQL.
La file administrative est `ban.writer-administrative-context`, sa reprise a le suffixe `.retry`,
sa quarantaine `.dead-letter`. Le worker admin doit utiliser le même vhost `/`.

Recette humaine, commandes et résultats attendus :
[guide du service administratif](../ban-district-admin/docs/context-review.md).
Parcours proposé non exécuté comme recette humaine ; les tests automatisés sont séparés.

```sh
# Unités du writer sans services
pnpm --filter @ban/ban-core-writer test
# Contrat réel avec ressources jetables et données fictives
RUN_ADMIN_CONTEXT_PIPELINE_TESTS=1 pnpm exec tsx --test tests/contracts/administrative-context.pipeline.mts
```

L'intégration utilise uniquement ses propres conteneurs nommés, labellisés, à stockage tmpfs.
Aucun worker partagé, référentiel réel ni base existante. Voir le guide administratif pour les
images locales requises et les limites de cet étage.

## Persistance et publication des BAL

Le writer construit les communes, toponymes et adresses à partir des lignes BAL
enrichies. Si toutes les lignes ont les identifiants nécessaires, il écrit dans
PostgreSQL puis dans MongoDB. Une ligne `numero=99999` requiert les identifiants
de commune et de toponyme, mais pas d'adresse : elle ne doit pas faire perdre
les identifiants du reste du fichier.

Le choix reste global au fichier : une ligne sans identifiant nécessaire impose
un repli vers MongoDB pour toutes les lignes. Ce repli n'est autorisé que si
aucune commune du fichier n'a déjà intégré une BAL avec cycle de vie. Sinon,
`BalLifecycleRegressionError` refuse le dépôt avant toute écriture, pour préserver
la cohérence de l'historique diffusé aux utilisateurs.

Une commune administrative sans toponyme ni adresse n'est pas une preuve d'une
intégration de BAL. Le contrôle recherche les objets courants et historiques,
même inactifs, et la marque `config.balLifecycle` enregistrée lors des nouvelles
intégrations. Le contrôle utilise le code INSEE et les identifiants de commune
fournis. Il ne modifie ni ne réactive les données historiques. Une panne de
lecture de cet état reste une erreur : elle n'autorise jamais le repli.

Les numéros ordinaires sont des entiers de 0 à 99998. Le zéro fourni reste un
zéro. Un numéro vide avec un identifiant d'adresse décrit une adresse sans
numéro ; sa valeur PostgreSQL est `NULL`. Sans identifiant d'adresse, un numéro
vide décrit uniquement un toponyme. La migration additive
`0012_allow_numberless_addresses` rend le numéro nullable dans les tables
courante et historique, sans convertir les zéros existants.

En repli, les clés de regroupement restent internes. Les documents MongoDB
publiés ne contiennent aucun Ban-ID reçu ou calculé, ni dans les références aux
parents, ni dans les objets imbriqués. Le code INSEE et les clés d'interopérabilité
restent disponibles. Le remplacement de la publication s'appuie sur le code INSEE,
afin de fonctionner également quand les identifiants changent.

Les écritures métier appartiennent au writer ; les fonctions de récupération de
`@ban/api` ne sont pas utilisées. PostgreSQL est écrit dans une transaction avec
contrôle des parents actifs et sans réactivation implicite. Des verrous par code
INSEE, pris dans un ordre stable, sérialisent les dépôts jusqu'à la fin de la
publication MongoDB. Une reprise identique ne crée pas de nouvelle version métier.

## Tests unitaires

La suite unitaire simule le client SQL, les collections MongoDB et le broker.
Elle vérifie la construction des objets, la matrice des numéros et identifiants,
les documents réellement transmis aux collections, le refus de régression et
les chemins de succès et d'échec, sans connexion à un service réel :

```sh
# Exécuter uniquement les tests unitaires du writer
pnpm --filter @ban/ban-core-writer test
```

Le commit PostgreSQL précède la publication MongoDB : une panne de diffusion
conserve le reçu durable. Les transferts et budgets sont décrits ci-dessous.
La publication versionnée conserve une version complète par commune ; aucune
atomicité entre les deux bases n'est annoncée.

La commande `test:prisma` reste une intégration explicite : elle charge une
configuration locale et interroge PostgreSQL. Ne pas l’utiliser comme suite
unitaire ni avec une base personnelle ou partagée.

## Interprétation de la sentinelle BAL

Les lignes portant la sentinelle `99999` produisent un toponyme sans adresse,
y compris si un identifiant d'adresse a été fourni. Cet identifiant superflu
n'est pas utilisé ; les identifiants de commune et de toponyme sont conservés.

La classification interne historique de la sentinelle reste testée, mais l'entrée
du writer refuse désormais les numéros hexadécimaux, négatifs, décimaux ou suivis
de texte. Cette validation s'applique aux deux versions BAL avant toute écriture.

## Intégration PostgreSQL isolée

La suite `tests/persistBal.postgres.test.ts` exige une base **neuve et dédiée**
nommée `ban_writer_rules_tmp`, un rôle fictif `bal_test`, une connexion loopback
et le commentaire de base `BAN isolated writer test`. Appliquer les migrations
Prisma avec `?schema=ban`, en utilisant une configuration qui ne charge aucun
`.env` personnel. Les données sont fictives et la suite refuse une base contenant
déjà des communes. Elle installe uniquement le trigger de référence de la fixture
SQL pour contrôler la conservation du numéro dans l'historique.

Dans un terminal à la racine du dépôt, après préparation et contrôle de l'identité
de cette base, fournir sa connexion dans `PG_URL` en mémoire :

```sh
# Vérification des écritures réelles, de l'historique et des imports concurrents
RUN_BAN_WRITER_POSTGRES_TESTS=1 pnpm exec vitest run apps/ban-core-writer/tests/persistBal.postgres.test.ts
```

La suite conserve ses données pour inspection. Détruire seulement la base ou le
conteneur jetable créé pour cet essai ; une nouvelle exécution exige une base
neuve. Elle ne démarre ni RabbitMQ ni MongoDB. Les erreurs et documents MongoDB
sont couverts séparément par les tests unitaires.

## Journal technique et reprise

Le worker réserve chaque identifiant de dépôt et l'empreinte canonique du message
complet dans `ban.writer_deposit`. La sérialisation ordonne les clés par unités
UTF-16, indépendamment de la collation. Elle conserve les clés Unicode exactes,
les valeurs et l'ordre des tableaux. Un rang PostgreSQL croissant est attribué
une seule fois, sous verrou de première réception ; ni UUID, ni date métier ne
donne l'ordre. Réutiliser cet identifiant avec un contenu différent est un refus
avant écriture métier. Le journal ne stocke aucune ligne et ne crée aucun Ban-ID.

Les reçus et manifestes calculés avec une sérialisation différente requièrent
une transition qualifiée avant reprise ou lecture. Le writer conserve leurs
empreintes stockées.

Pour une contribution postale structurée, le reçu lie le message au format de
projection `postal-v1`. Une colonne CSV textuelle conserve son empreinte historique.
Avant d’activer les contributions, arrêter les anciens consommateurs et terminer
les dépôts en attente avec leur version d’origine. Appliquer la même procédure
avant un retour arrière. Une version incompatible ne doit pas republier une autre
interprétation du même dépôt après le commit PostgreSQL. Le message est transféré
en quarantaine sans modifier le reçu. Après vérification du reçu et des files,
rejouer la livraison avec le writer compatible et le même numéro de tentative.
Le nouveau writer reconnaît aussi les anciens doublons terminés sans les republier.

### Changement du référentiel après écriture PostgreSQL

Le code est contrôlé au moment de la première écriture. La transaction
PostgreSQL valide ensemble les données, le rang des communes et la progression
du dépôt. L’empreinte identifie le message enrichi à reprendre. Le reçu ne
contient pas une copie de la BAL.

**Exemple.** Un dépôt est validé avec le code fictif `96001`. MongoDB tombe
en panne, puis le référentiel passe à `96002`. Si le Ban-ID est toujours
actif et que personne n’a repris le code `96001`, le même dépôt termine sous
`96001`, avec ses clés et ses résultats postaux. Il n’écrase jamais le code
officiel `96002`. Seul un **nouveau dépôt** utilise les données actualisées.

| Situation | Comportement |
| --- | --- |
| Code différent dès le premier contrôle du writer | Refus avant écriture. Soumettre une BAL à jour. |
| Même dépôt après validation PostgreSQL | Vérifier le contenu, le rang et les communes, puis terminer la publication. |
| Ancien code réattribué, commune absente, sans code ou inactive | Bloquer la reprise et vérifier le référentiel. |
| Dépôt plus récent déjà appliqué | Empêcher le retour à l’ancienne version. |
| Repli sans écriture métier PostgreSQL | Conserver le contrôle du code et de l’historique avant publication. |

Un dépôt déjà placé en quarantaine reste en quarantaine. Contrôler son
reçu et les versions actives avant toute intervention. Ne jamais modifier
un reçu pour contourner un refus ni rejouer un contenu différent sous le
même identifiant. Les deux bases n’ont pas de transaction commune.

La migration additive `0020_writer_deposits` doit être appliquée avant le worker.
Avec `LOOKUP_ENABLED=1`, appliquer aussi `0022_writer_lookup_outbox` avant son
démarrage. La clôture canonique et le [relais durable](src/lookup/publication.md#relais-durable)
ont des budgets de reprise distincts.
Le writer n’interroge pas les tables postales pour son journal. Leur migration le
précède néanmoins dans la chaîne commune. Vérifier le [prérequis PostGIS](../../packages/prisma-client/migration.md)
avant de migrer, même sans service postal actif.
La réussite PostgreSQL et les rangs des partitions concernées sont enregistrés
**dans la transaction des données**, même pour une décision sans IDs (uniquement
des métadonnées dans ce cas). Le reçu technique ne compte jamais comme intégration
d'une commune. Après commit, une reprise saute les écritures PostgreSQL et
reprend MongoDB. Le mode enregistré reste celui du fichier ; une reprise en
repli relit aussi l'historique avant publication et échoue si cette lecture est
indisponible. Une reprise ancienne est refusée dès qu'un rang supérieur a été
appliqué à l'une de ses partitions. Les verrous INSEE et identifiants conservent
les contrôles de concurrence et de transfert existants.

`persistBal` accepte un contexte de progression ; le worker le fournit toujours
via `withDeposit`. L'appel direct sans contexte est réservé aux vérifications
isolées de politique métier et n'offre pas de garantie de reprise durable.

## Échecs et réessais applicatifs

Le writer tente le traitement initial, puis planifie au plus trois réessais à
trente secondes. `retry_count`, la destination et l'échéance sont conservés dans
le journal, avant transfert. Un nouveau worker ne réinitialise pas ce budget.
Une livraison après crash n'est pas un nouvel essai planifié : elle peut répéter
l'étape inachevée, sans consommer arbitrairement un essai supplémentaire. Aucune
exécution exactement une fois n'est promise.

Les validations BAL, parents absents/inactifs, identifiant réutilisé et régression
sont définitifs ; ils vont immédiatement en quarantaine. Les erreurs techniques
inconnues restent temporaires, puis vont en quarantaine après épuisement.
Les messages invalides sans identité utilisable vont directement en quarantaine.
Les diagnostics n'incluent ni contenu de BAL ni erreur brute de stockage.

Les nouvelles files `ban.writer.retry.v1` et `ban.writer.quarantine.v1` laissent
`ban.writer` inchangée. Chaque transfert utilise une publication persistante,
mandatory et confirmée via la primitive partagée `publishConfirmed`. L'original
est acquitté seulement après confirmation et absence de retour non routable.
Si journal ou transfert échoue, l'original reste en charge trente secondes puis
est explicitement remis en file. Un ancien message retransfère l'essai déjà
réservé ; il ne remet pas le budget à zéro et ne rejoue pas les enrichisseurs.

La file d'attente est **quorum**, avec TTL trente secondes, dead-letter vers
l'échange par défaut et la seule file writer, stratégie `at-least-once` et
overflow `reject-publish`. RabbitMQ 3.10+ avec feature flag `stream_queue` activé
est requis pour cette garantie de retour ; vérifier les politiques opérateur
qui peuvent prendre priorité. Une confirmation d'entrée en attente ne suffit
pas à garantir le retour TTL : la stratégie conserve le message tant que sa
cible ne l'a pas confirmé. Ne pas remplacer ces paramètres par une file classic
ni modifier les propriétés d'une file existante. Si l'infrastructure ne supporte
pas ce contrat, le worker ne doit pas être activé.

Référence : [dead-lettering quorum au moins une fois](https://www.rabbitmq.com/docs/quorum-queues#dead-lettering).

Les partitions identifiées par un UUID utilisent sa casse canonique PostgreSQL. Un changement
de casse ou de code communal ne permet donc pas à une reprise ancienne de contourner le rang
déjà appliqué à cette même commune. Les lignes reçues et leur empreinte restent inchangées.

## Préparation et activation MongoDB

Le module `mongoPublication` fournit un socle de diffusion indépendant des
représentations lookup. Il ne demande ni contexte administratif, ni identifiant
legacy, ni enrichissements supplémentaires. Il reçoit uniquement les objets
courants et le reçu canonique PostgreSQL, dont il réutilise identité, empreinte,
rang et mode de persistance. Il ne réserve aucun ordre dans MongoDB et ne
conserve aucune copie de lignes BAL.

Trois nouvelles collections séparent documents projetés immuables, métadonnées
de version et manifestes : `balPublicationDocuments`, `balPublicationVersions`,
`balPublicationManifests`. Une version possède des identifiants techniques
stables. Ces identifiants enveloppent les documents de diffusion ; ils ne sont
jamais exposés comme Ban-ID. Les dates techniques des objets imbriqués sont
figées lors de la première préparation ; les dates métier restent inchangées.
Le repli retire récursivement les identifiants BAN, les références et les clés
de ciblage des documents, tout en conservant les données internes de travail.
Les objets, les verrous, le manifeste et les recherches utilisent le code INSEE
sans espaces de début ou de fin. Le contrôle de repli compare aussi les codes
historiques sous cette forme lors de la lecture PostgreSQL. Les lignes reçues,
leur empreinte et les enregistrements historiques restent intacts.

Pour une partition qui correspond à un seul Ban-ID de commune, le manifeste
conserve une empreinte technique de cet identifiant (`owner`). Un index
clairsemé sur les manifestes qui portent cette information permet de comparer
les rangs des publications de la même commune. Dès que la nouvelle version
est active, le lecteur ignore l’ancien code, même si le marquage du retrait
(`retiredBy`, rang du remplaçant) doit être repris. Ce marquage est rejouable.
Le nettoyage peut ensuite supprimer les anciens documents sans toucher au
nouveau code. Si une autre commune reprend le code libéré, le writer termine
les retraits interrompus avant le transfert. Le rang du retrait ne bloque
que les dépôts de la commune qui a changé de code.

Lors d'une reprise avec identifiants après validation PostgreSQL, le writer
verrouille le référentiel communal en lecture partagée jusqu’à la publication
MongoDB. Les lectures continuent, mais les écritures sur `ban.district`
attendent. Un échec libère le verrou sans annuler les données déjà validées.

**Retour arrière** — Conserver un lecteur qui comprend les retraits tant que
les manifestes correspondants existent. Un ancien lecteur pourrait afficher
une commune retirée ou signaler une incohérence après nettoyage. Vider les
files ne suffit pas à rendre ces manifestes compatibles.

**Avant bascule**, terminer les traitements en cours avec la même génération
du writer et mettre à niveau les lecteurs. Les versions antérieures sans
`owner`, les replis et les partitions ambiguës restent gérés par code.
Aucune association historique n’est déduite automatiquement. Avant de
changer leur code, inventorier ces publications et, si nécessaire, republier
sous contrôle la commune identifiée avec son code encore en vigueur.

La préparation est rejouable : elle n'altère ni l'ancienne version ni le
manifeste. Le nombre et l'empreinte complète des documents relus sont contrôlés
avant de déclarer la version prête. Chaque document est mesuré **avec son
enveloppe** contre la limite BSON de 16 Mio ; aucune troncature, augmentation
ou limite arbitraire du nombre de lignes n'est ajoutée. Un dépassement refuse
la préparation et laisse la publication précédente active.

L'activation remplace conditionnellement le seul manifeste de la commune.
Un manifeste de rang supérieur interdit une activation ancienne. Un crash
après la bascule est reconnu au rejeu avant toute nouvelle préparation. Une
BAL multicommunale bascule commune par commune : un échec peut laisser une
commune sur sa nouvelle version et l'autre sur l'ancienne, chacune complète.
Ce socle fonctionne sur MongoDB standalone, sans transaction distribuée.
Le worker courant utilise ce socle après sa décision canonique de persistance.

### Qualification MongoDB isolée

Dans un terminal à la racine, fournir `WRITER_TEST_MONGO_URL` uniquement vers
un conteneur MongoDB standalone neuf, publié sur `127.0.0.1` avec un port libre
non standard. Aucun `.env` personnel n'est chargé par le test.

```sh
# Qualification des versions et des fenêtres de panne
RUN_BAN_WRITER_MONGO_TESTS=1 pnpm exec vitest run apps/ban-core-writer/tests/mongoPublication.mongo.test.ts
```

La suite crée automatiquement des bases fictives portant un préfixe aléatoire
`ban_writer_publication_`, puis ne supprime que celles qu'elle a créées.
En cas d'arrêt forcé, détruire uniquement le conteneur jetable utilisé pour cet
essai. Aucun ancien document n'est déclaré complet et aucune migration MongoDB
ne s'exécute au démarrage.

### Lecture technique et nettoyage

`readActive(codeInsee)` constitue le contrat minimal de lecture, sans route
HTTP. Il renvoie `null` si aucun manifeste n'existe, sinon un résultat complet
matérialisé contenant le manifeste et les trois listes de documents publiés.
L'identité de version demeure dans le manifeste technique ; les objets retournés
ne contiennent pas l'enveloppe de stockage. Le lecteur vérifie nombre et empreinte
sur les valeurs réellement lues avant de répondre. Un nettoyage pendant un
curseur incomplet provoque une relecture du nouveau manifeste. Une incohérence
sur une version toujours active reste une erreur, sans retour silencieux vers
une ancienne publication. Les valeurs déjà lues entièrement restent un instantané
cohérent après bascule. Aucun curseur MongoDB brut ne doit être diffusé au client.

`cleanup(codeInsee)` ne vise que des versions terminées de rang strictement
inférieur au manifeste actif, ou leurs suppressions déjà commencées. Les
préparations en cours et les versions plus récentes sont exclues. Le rang du
manifeste ne pouvant que croître, aucune candidate ne peut redevenir active.
Un échec de suppression ne modifie pas le manifeste et la suppression est
rejouable. Les métadonnées conservées comme tombstones empêchent de recréer une
version supprimée ; les balayages suivants retirent aussi une éventuelle écriture
tardive d'une préparation concurrente de cette même version obsolète.

Ce protocole n'ajoute ni bail, ni verrou de lecture, ni copie de source. Il ne
purge pas les préparations abandonnées et ne touche pas aux anciennes collections.
Ces données nécessitent une opération de maintenance explicite ; leur présence
n'autorise ni réparation silencieuse ni déclaration d'achèvement arbitraire.
Le nettoyage est une maintenance après publication, pas une condition d'ACK.

## Parcours courant et transition des lecteurs

Le worker suit une seule décision canonique : validation BAL, choix global de
persistance et contrôle d'historique, éventuel commit métier PostgreSQL avec reçu,
préparation MongoDB, activation, marquage final puis ACK. Aucune projection ne
consomme indépendamment une BAL prête. Après un commit PostgreSQL suivi d'une
panne MongoDB, le même reçu reprend seulement la diffusion. Après bascule mais
avant marquage final, le manifeste actif est reconnu sans nouvelle publication.
Le nettoyage s'exécute ensuite comme maintenance ; son échec est signalé sans
annuler une publication déjà complète ni son acquittement.

`readMongoPublication(db, codeInsee)` choisit la publication active et ne diffuse
pas l'enveloppe des documents versionnés. Pour un code retiré, il renvoie
`mode: 'retired'`, `complete: false` et trois listes vides. Les données
historiques ne réapparaissent pas. En l'absence de manifeste, il consulte
les anciennes collections `districts`, `commonToponyms`, `addresses` par code INSEE
et retourne explicitement `mode: 'legacy', complete: false`. Il vérifie une seconde
fois le manifeste après cette lecture, pour donner priorité à une activation
survenue entre-temps. Aucun ancien jeu n'est réputé complet, réparé ou migré.
Dès qu'une version complète est active, une erreur de lecture de cette version
reste une erreur ; elle ne permet pas de revenir aux anciennes données.

Le démarrage ne supprime ni ne copie les anciennes collections. Elles restent
disponibles pour la lecture héritée et les outils de récupération. Le nettoyage
versionné ne les vise jamais. Leur retrait nécessite un inventaire et une
opération distincte, après disparition des consommateurs hérités.

Inventaire des consommateurs du dépôt : le writer était l'unique utilisateur
courant de ces trois collections ; `@ban/api` conserve des handles dans
`src/db/mongoCli.ts` et l'outil d'écriture de récupération `writeInMongoDb`, sans
lecteur courant qui les consomme. L'exporteur lit PostgreSQL. Il n'existe donc
aucune route de lecture héritée à rediriger dans le socle courant. Le lecteur
technique ci-dessus est l'adaptateur à employer ; les lecteurs spécialisés et
l'API publique doivent adopter leur contrat de représentation à leur étage.
Les entrées HTTP BAL ne sont pas modifiées par ce raccord.

### Qualification conjointe des deux stockages

Dans un terminal à la racine, utiliser une base PostgreSQL neuve
`ban_writer_publication_tmp`, rôle `bal_test`, marquée par le commentaire
`BAN isolated writer publication test`, et un MongoDB standalone jetable dédié.
Appliquer les migrations avec une configuration isolée sans chargement de `.env`. Fournir `PG_URL` et
`WRITER_TEST_MONGO_URL` en mémoire ; ne charger aucun `.env` personnel.

```sh
# Qualification du commit PostgreSQL, de la bascule et du marquage final
RUN_BAN_WRITER_PUBLICATION_TESTS=1 pnpm exec vitest run apps/ban-core-writer/tests/writerPublication.integration.test.ts
```

La suite crée automatiquement des bases MongoDB fictives `ban_writer_chain_` et
ne supprime que celles qu'elle a créées. Les objets PostgreSQL fictifs sont
conservés pour inspection. Détruire seulement les ressources jetables préparées
pour cet essai. Les interruptions sont provoquées aux points de stockage ; il
ne s'agit pas d'une qualification par arrêt forcé du système d'exploitation.

## Évolution de la capacité

Le [plan de réutilisation pour les gros imports](docs/capacity.md) conserve un
seul jeu JSON de travail, le journal technique PostgreSQL et les projections
versionnées. Les messages par référence, l'archivage et la comparaison métier
restent des travaux distincts. Aucune copie de source lookup n'est requise par
le socle de diffusion.
