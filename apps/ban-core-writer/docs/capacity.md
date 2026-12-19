# Réutiliser le socle pour les gros imports

Le journal PostgreSQL du writer reste l'autorité d'identité, d'empreinte, d'ordre
et de progression durable. Une future notification par référence doit reprendre
ce reçu et son budget ; elle ne doit pas introduire un compteur lookup ou
réserver un nouvel ordre à chaque lot ou enrichisseur. Son empreinte devra viser
le contenu normalisé scellé, indépendamment du transport utilisé.

Le futur jeu JSON normalisé et enrichi est unique par import. Le writer doit
le consommer par lots, sans le recopier dans le journal technique ni dans une
collection de sources lookup. L'archive CSV S3 et les projections de diffusion
ont des rôles distincts et ne remplacent pas ce jeu de travail partagé.

Les lots enrichis ne sont publiables qu'après scellement de la source et
achèvement des contributions requises. Une commune complète est préparée hors
publication active, puis son manifeste bascule conditionnellement avec le rang
du reçu. Le choix PostgreSQL/MongoDB reste global au fichier, même quand les
communes sont préparées séparément. Le reçu PostgreSQL est écrit dans la même
transaction que les données concernées ; la reprise n'en refait pas les écritures.

La lecture actuelle matérialise et vérifie une version entière. Le parcours
borné devra préserver ce contrat de cohérence tout en bornant la mémoire ; il ne
peut transmettre un curseur brut susceptible d'être invalidé par le nettoyage.
Les projections sont soumises à la limite BSON par document, sans augmentation
ni troncature. Le nettoyage ne doit pas supprimer le travail encore nécessaire
à une préparation ou à une reconstruction autorisée.

La comparaison métier et les suppressions demandent un inventaire communal
complet et les règles de parenté, d'activité et de transfert du service propriétaire.
Un lot isolé ou une panne de comparaison ne prouve jamais l'absence de changement.
Le traitement des deltas ne doit ni attribuer un nouvel ordre lors d'une reprise,
ni contourner la décision canonique de persistance.

Ces travaux restent à réaliser et qualifier : upload en flux, archive S3,
messages RabbitMQ par référence, enrichissements par contributions partielles,
writer borné et comparaison métier. Le socle courant n'implémente pas ces
infrastructures et ne promet pas d'atomicité distribuée entre PostgreSQL et MongoDB.
