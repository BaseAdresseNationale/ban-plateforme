# Publication lookup V1

## Invariants

Le writer publie d’abord la BAN via le chemin canonique. Avec `LOOKUP_ENABLED=1`,
il clôture ensuite le dépôt et enregistre la demande de projection en une
seule instruction PostgreSQL. Un relais indépendant envoie `bal.lookup.accepted`
avec le rang durable du dépôt. Le worker Lookup prépare ses documents par
commune. Un import en repli n’alimente pas Lookup V1, qui requiert des Ban-ID.
Une commune dont il manque le contexte administratif ou dont une ligne a un
numéro absent, `null`, vide ou composé d’espaces n’alimente pas non plus cette
projection. Zéro reste un numéro valide. Un type de position inconnu donne
`autre` aussi bien sur l’adresse que dans la liste de ses positions.
Avant de publier sur RabbitMQ, le relais réserve dans `lookupMessages` le rang
et l’empreinte `acceptedHash` du contenu complet qu'il tire de la demande
PostgreSQL clôturée. Le consommateur vérifie cette réservation sur le primaire
avant de préparer une commune ou de retirer un alias. Un message sans preuve,
modifié ou présentant un autre rang part en quarantaine. Le droit d’écriture
dans ce journal MongoDB doit rester réservé au writer. Restreindre également
les droits de publication sur la route d’acceptation.

Avant toute mise à niveau depuis un writer sans cette preuve, suspendre les
dépôts et terminer le relais, les files et les reprises avec leur version
d’origine. Vérifier les demandes bloquées et les quarantaines avant l’arrêt.
Ne pas créer de preuve pour un ancien reçu à partir du message reçu. Si une
nouvelle projection est nécessaire, utiliser un nouveau dépôt validé.
À sa **première réception durable par le writer**, un rang global monotone lui est attribué.
Ce rang ordonne les demandes de publication et leurs reprises, pas les révisions métier,
les requêtes HTTP en amont ni `idRevision`/`dateRevision`. Une BAL multicommunale est partitionnée
par UUID communal ; toutes ses demandes `lookupRequests` héritent du même rang et sont réservées
avant la première publication. La visibilité est atomique par commune, sans atomicité entre communes.
Après chaque bascule de BAL, le writer relit la révision administrative. Si elle a avancé
pendant la préparation, il reprend la projection au même rang avant acquittement.

`lookupCounters` contient un seul slot `pending` associant identifiant, hash, communes et rang
attribué dans la même mise à jour atomique. Un worker suivant termine ce slot avant d’attribuer
le suivant. Un crash avant la copie dans le journal ne permet donc jamais à une ancienne demande
de recevoir un rang plus récent. Les trous locaux sont normaux. Réutiliser un identifiant avec
un contenu différent est refusé avant publication, y compris pour une autre partition.

L’ordre de publication est `(rang BAL, nombre de retraits, révision administrative)`. Une nouvelle BAL gagne sur
une ancienne ; le contexte administratif ne peut toutefois jamais régresser. Le contexte retenu
est le plus récent entre la contribution, le cache validé `administrativeContexts` et la version
active. Un CAS détectant un contexte plus récent recommence la préparation avec le même rang BAL.
Un refresh conserve le rang de la BAL active et compare précisément sa version source ; si une
nouvelle BAL a basculé, il recommence sur cette nouvelle source. Les reprises sont bornées et une
contention persistante reste une erreur technique réessayable.

## Transferts entre communes

Seul un même Ban-ID du même type (adresse ou toponyme) publié à un rang
canonique strictement supérieur établit une nouvelle appartenance communale.
Une collision de codes ou d’identifiants legacy ne suffit jamais. Deux communes
qui revendiquent le même objet dans un seul dépôt sont refusées avant bascule.
Les publications sans rang canonique ne sont pas une preuve de transfert.

Après bascule de la destination, le writer enregistre dans `lookupOwners` le
dernier rang et la commune par type et Ban-ID. Chaque mise à jour est monotone.
Le writer termine cette étape avant de remplacer un manifeste après un arrêt brutal.
Il vérifie les alias des objets concernés, puis republie la source active de chaque
ancienne commune sans les objets transférés, en conservant son rang et ses autres
objets. Les alias UUID et legacy de l’ancien objet cessent ainsi d’être visibles.
Les listes et les compteurs sont recalculés, y compris lorsque le dernier numéro
quitte sa voie. Une adresse peut conserver le libellé de son parent transféré
sans lui attribuer à nouveau un alias dans la commune d’origine.

Les bascules restent indépendantes. Une lecture ambiguë répond temporairement
`503`. Après interruption, rejouer la demande de destination, même si sa version
est déjà active ou dépassée. Le contrôle des anciens alias est inclus dans ce
rejeu. Le rang maximal des appartenances survit au nettoyage des versions.
À rang et source inchangés, chaque retrait modifie l’identité de la version et
augmente son compteur de retraits. Un rafraîchissement concurrent doit repartir
de la source active si cette dernière a changé.

Avant bascule depuis une projection antérieure sans trace du rang canonique sur
ses alias, inventorier les communes concernées et organiser leur republication
contrôlée à partir de BAL validées. Le writer ne déduit aucune appartenance de
ces anciens alias. Aucune réaffectation automatique des données historiques.

## Préparation et visibilité

Les lignes sources sont conservées en blocs bornés dans `lookupSources`, avec hash, nombre de
lignes et marqueur d’achèvement dans la demande. Aucune commune entière n’est stockée dans un
unique document source. Les documents de lecture et alias sont immuables par version ; leur
identité et leur hash doivent correspondre sur rejeu. La date technique de préparation est
réservée une fois. Le bail de préparation a une durée de 60 secondes et est renouvelé par lots.

Tous les payloads JSON, documents et alias doivent être prêts avant le basculement du seul
`lookupManifests` communal. Le calcul BSON vérifie une marge de 1 Kio sous 16 Mio pour chaque
document, y compris commune avec voies et voie avec numéros. Un dépassement refuse la nouvelle
version ; il n’y a ni troncature ni publication partielle. Mongo standalone suffit : pas de
transaction multidocument ni replica set requis. Écritures `majority`, lectures `primary`.

La confirmation du manifeste peut précéder un crash avant la terminalisation de la version ;
le rejeu répare cet état sans republier. Un ancien rang ne peut remplacer le manifeste récent.
Un crash après publication broker et avant ACK peut provoquer des doublons ; aucune promesse
« exactement une fois ». Le writer acquitte le message global seulement après l’achèvement
ou dépassement de toutes les communes. Une panne de la seconde commune garde la première entière
et le rejeu reprend sans réattribuer de rang.

## Nettoyage sûr et éventuel

Le nettoyage est déclenché après publication. Il peut aussi être appelé explicitement via
`createLookupPublisher(store).cleanup(districtId)` sur un UUID vérifié et des destinations dédiées.
Aucune donnée active n’est supprimée. Les préparations avec bail actif sont conservées ; une
préparation expirée et strictement dépassée peut être terminalisée puis purgée.

`deleting` est conservé jusqu’à confirmation de toutes les suppressions (documents, alias,
sources) et de la mise à jour du marqueur source ; chaque étape est rejouable. `deleted` est un
tombstone conservé pour empêcher republication. Les tombstones sont rebalayés sans recompter
les suppressions, car un ancien propriétaire peut encore terminer un upsert retardé. Les demandes
sources dépassées sans version sont également balayées. Un balayage ultérieur retire ces
orphelins éventuels ; il ne s’agit pas d’une clôture instantanée des écritures déjà parties.
Les journaux de demandes/ordres restent conservés pour la garantie de rejeu ; leur rétention
métier n’est pas introduite dans ce lot. Un service arrêté ne réalise pas de nettoyage périodique.

## Relais durable

Activer Lookup seulement après la migration `0022_writer_lookup_outbox`. Après
publication canonique MongoDB, les dépôts avec identifiants sont enregistrés
temporairement dans `ban.writer_lookup_outbox`. Le reçu terminé ne prouve ni la
livraison au worker Lookup, ni la visibilité dans l’API. Un échec de la clôture
SQL reste une erreur du writer. Une relivraison d’un dépôt terminé ne recrée pas la demande.

Le relais sélectionne une demande exigible sous verrou avec `SKIP LOCKED`.
Il supprime son corps après confirmation du routage ou si aucune commune
n’est éligible. Un arrêt après envoi et avant commit peut redélivrer le même
contenu au même rang. Les erreurs de préparation ou de publication consomment
un budget distinct de trois reprises à trente secondes après l’essai initial.
Le relais signale `lookup-relay-blocked` au quatrième échec. La demande bloquée
reste stockée, sans modifier la publication ni la quarantaine canoniques.
Surveiller les corps en attente, en particulier lors d’une panne prolongée.

Dans psql, après vérification de la base et des droits de l’opérateur, relever
le rang bloqué sans afficher le corps. Après correction de la cause et
contrôle de la destination, remplacer le rang demandé par le seul rang validé.

```sql
-- Contrôle des demandes bloquées
SELECT rank, attempts, due_at FROM ban.writer_lookup_outbox WHERE attempts = 4;
\prompt 'Rang validé pour le rejeu : ' lookup_rank
-- Réouverture de la seule demande bloquée sélectionnée
UPDATE ban.writer_lookup_outbox SET attempts=0, due_at=now()
WHERE rank=:'lookup_rank'::bigint AND attempts=4 RETURNING rank;
```

Attendre une ligne modifiée, puis contrôler la disparition de la demande,
la file de quarantaine Lookup et la version visible de chaque commune éligible.
Le relais ne reprend pas les dépôts mis en quarantaine par un writer antérieur.
Ne pas alterner les modes du writer pendant la reprise de dépôts incomplets.

## Files de reprise

La file administrative est partagée par les deux modes du writer. Éviter
de faire coexister des consommateurs avec et sans Lookup. Lors d’une bascule,
suspendre la diffusion, vérifier les messages en attente, en reprise et en
quarantaine, puis arrêter les anciens consommateurs avant de démarrer les nouveaux.
Quand Lookup est actif, comparer la révision du cache à celle du manifeste pour
chaque commune déjà projetée. En cas d’écart, [rediffuser le contexte](../../../ban-district-admin/README.md#diagnostiquer-une-livraison-en-attente)
et vérifier la révision visible. Le redémarrage seul ne rejoue pas un message
acquitté ou transféré en quarantaine.

Les reprises de publication et de mise à jour administrative utilisent des files quorum.
Après 30 secondes, RabbitMQ conserve chaque message jusqu’à confirmation de son retour
vers sa file de travail. Si les files de reprise existent en mode classique, suspendre
les producteurs, laisser les consommateurs vider les files, puis arrêter les consommateurs.
Vérifier que les compteurs de messages prêts et non acquittés sont nuls avant de supprimer
uniquement les anciennes files de reprise vides. Redémarrer les consommateurs pour les
recréer en quorum avant de relancer les producteurs.

## Preuves

Les unités testent les décisions et erreurs sans services ; les intégrations Mongo réelles
simulent les fenêtres après attribution de rang, après basculement, pendant purge, avec baux
expirés ou upserts retardés. Elles couvrent aussi la BAL multicommunale, le contexte ancien
arrivant après le nouveau, la course refresh/nouvelle BAL et la limite BSON. Le test worker ajoute
confirmations, retour TTL, DLQ et refresh réel. Le parcours merger→writer utilise les mêmes
factories de runtime et des contributions fictives explicitement produites.
