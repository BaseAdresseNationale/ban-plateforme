# Writer BAN et signalements

Le writer conserve le parcours BAL existant et utilise une consommation
séparée pour les signalements, sans appliquer leurs propositions aux objets BAN.
Le processus habituel démarre également ce consommateur. Un point d'entrée dédié permet
de traiter uniquement les signalements, sans connexion MongoDB obligatoire.

## Coordonnées natives des imports BAL

Le writer conserve les coordonnées WGS84 et les valeurs `x`/`y` natives des
nouveaux imports dans les géométries d'adresses et de toponymes. La projection
native porte un identifiant EPSG et un nom usuel dans `geometry.legalMapProjection`.
Le stockage conserve la précision fournie ; les exports 0.5 arrondissent les degrés
à sept décimales et les mètres à deux. Aucune reprojection n'est effectuée.

Le champ enrichi facultatif `ban_enrich_coordinate_system` déclare explicitement
le référentiel des x/y, par exemple `EPSG:2154`. Il est prioritaire sur les
conventions BAL connues. Hors de ces conventions, une déclaration explicite est
requise ; une paire x/y incomplète ou non numérique est refusée. Les règles
territoriales figurent dans la
[spécification de publication](../ban-core-exporter/specifications/ban-diff/v0.5/specifications/SPECIFICATION_BAN_DIFF_V0.5.md).
Une ligne sans coordonnées conserve une géométrie sans valeur exploitable.
Les coordonnées historiques absentes restent indéterminées.

## Préparer le service

Utiliser Node.js 26 et pnpm 12.29.0. La migration additive `0015_change_reports` est requise,
dans l’ordre du registre Prisma. Vérifier la destination PostgreSQL avant
toute migration selon la procédure du package Prisma ; aucun bootstrap ou reset implicite.
Les producteurs et empreintes de tokens sont provisionnés par l'outil de `ban-core-api`.

```sh
# Générer le client Prisma depuis le schéma, sans connexion métier.
pnpm --filter @ban/prisma-client prisma:generate

# Construire les dépendances partagées puis les services.
pnpm build

# Démarrer le seul worker de signalements avec la configuration explicite ci-dessous.
pnpm --filter @ban/ban-core-writer start:reports
```

Le point d'entrée dédié lit directement l'environnement et ne charge aucun fichier `.env`.
Variables requises : `PG_URL`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_USER`,
`RABBITMQ_PASSWORD`. Le vhost utilisé est `/`. Le pool PostgreSQL du package Prisma est
réutilisé ; le worker n'ajoute pas de connexion globale indépendante.

Pour les imports et exports, démarrer également `ban-core-api`, `bal-parser` et
`ban-core-exporter` avec leurs configurations explicites et le même broker/base.
Le lancement de ces services historiques conserve leur configuration habituelle.
Voir les [routes HTTP](../ban-core-api/docs/change-reports/api.md), le
[format CSV](../ban-core-api/docs/change-reports/csv.md) et les
[exports dédiés](../ban-core-exporter/docs/change-reports.md).

## Traitement et reprises

L'API enregistre une demande dans `ban.report_import` ou `ban.report_export`, puis répond
`202`. Le worker relaie les demandes non livrées vers RabbitMQ : il ne marque la livraison
qu'après confirmation persistante et routable. Une publication non routable, par exemple
avant le premier démarrage du parser, laisse la demande disponible pour la prochaine passe.

Le parser publie `report.parsed`. Le writer verrouille le job, valide chaque groupe,
enregistre dans `address_s`, `common_toponym_s` ou `district_s`, puis acquitte le message.
Les erreurs métier sont rapportées par ligne ; une erreur SQL annule la transaction.
Les nouvelles écritures n'utilisent pas les fonctions de recovery des données BAN.

La référence externe est unique par producteur, indépendamment du token. Une nouvelle
livraison identique ne réécrit pas le signalement. Une référence au contenu différent est
une erreur. Les valeurs originales sont conservées dans `submitted_changes` ; `changes`
contient les changements déduits à réception après retrait du contexte inchangé.
La proposition initiale et sa référence sont protégées contre les modifications par SQL.

Les erreurs techniques passent par trois reprises de 30 secondes, puis
`ban.report-writer.dead-letter`. Un échec terminal identifié est enregistré sur le job avant
son acquittement. Si l'état d'erreur ou la quarantaine ne peuvent être confirmés, le message
original reste disponible. Un rejeu administratif reste explicite ; aucune garantie
d'exécution exactement une fois n'est annoncée.

## Réévaluation

Des triggers additifs sur les objets BAN alimentent `ban.report_recheck`, y compris quand
les changements proviennent d'un autre chemin d'écriture. Le worker traite cette file avec
des verrous `SKIP LOCKED` : champs indépendants et traductions non concernées sont préservés.
Une demande satisfaite devient `obsolete` ; une évolution incompatible devient `conflict`.
Les parents doivent être actifs ou proposés en création par le même producteur.
La révision augmente seulement si le statut ou la projection change. Un signalement
obsolète reste fermé ; un nouveau besoin nécessite une nouvelle proposition.

Pour l'historique administratif, les informations explicitement présentes dans
`meta.ban.oldDistrict.id` et `meta.ban.oldDistrict.code` sont exposées comme références
historiques. Aucun `mainId` courant n'est interprété comme une commune historique.

## Projection MongoDB facultative

Par défaut, le point d'entrée dédié fonctionne sans MongoDB. Pour activer la projection,
définir `REPORT_MONGO_ENABLED=true`, `REPORT_MONGO_URL` et `REPORT_MONGO_DB`.
La collection `changeReports` est dédiée aux signalements. Le processus BAL utilise sa
connexion MongoDB existante lorsque le même indicateur est activé.

Les transactions SQL alimentent `ban.report_projection`. Le projecteur effectue un upsert
par identifiant et retire l'entrée de file seulement après succès. Une panne MongoDB
conserve la file et ne supprime aucun document d'adresse, de toponyme ou de commune.
Cette projection peut être momentanément en retard sur PostgreSQL.

## Vérifier

Les suites unitaires n'ouvrent aucun service. Les intégrations ci-dessous créent leurs
propres ressources jetables, liées à des ports loopback aléatoires, puis les nettoient.
Ne pas fournir de configuration personnelle ou de production.

```sh
# Exécuter les tests du writer, du relais et des reprises.
pnpm --filter @ban/ban-core-writer test

# Qualifier migration, fixtures CSV, persistance et réévaluation sur PostgreSQL jetable.
pnpm --filter @ban/ban-core-writer test:reports:postgres

# Après construction : qualifier les quatre services avec PostgreSQL et RabbitMQ jetables.
RUN_REPORT_PIPELINE_TESTS=1 pnpm exec tsx tests/contracts/change-reports.pipeline.mts
```

## Écriture des BAL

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

La migration additive `0020_writer_deposits` doit être appliquée avant le worker.
Son numéro suit les migrations déjà réservées aux autres composants ; celles-ci ne
sont pas nécessaires au writer courant. Les migrations publiées restent intactes.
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
pas l'enveloppe des documents versionnés. En l'absence de manifeste, il consulte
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
