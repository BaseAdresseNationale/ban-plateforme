# bal-parser

Ce service consomme les CSV reçus par les entrées BAL de l'API et publie leurs
lignes normalisées dans `bal.parsed`, sous la forme `{ id, rows }`. La lecture CSV
et l'adaptation des colonnes sont réalisées ici, avant les enrichissements.

## Formats acceptés

Les fichiers BAL 1.4 conservent leurs champs `voie_nom` et `voie_nom_<langue>` et
leurs comportements existants. Un identifiant vide dans la première ligne ne
change pas le format détecté. Aucun décodeur BAL 1.3 n'est ajouté.

La présence d'un en-tête `toponyme` ou `toponyme_<langue>` signale BAL 1.5. Le nom
principal devient `voie_nom` ; les variantes dont le suffixe contient trois lettres
minuscules deviennent `voie_nom_<langue>`. Les colonnes originales et annexes sont
conservées. Une colonne 1.5 présente est prioritaire sur son équivalent 1.4, même
vide : un nom principal vide est une erreur, sans repli vers `voie_nom`.

Pour BAL 1.5, le parser vérifie les prérequis nécessaires à l'intégration :

- UUID de commune et de toponyme valides lorsqu'ils sont fournis ;
- nom principal non vide ;
- numéro vide, ou écrit en chiffres et compris entre 0 et 99999 ;
- UUID d'adresse valide lorsqu'il est fourni, sauf pour la sentinelle 99999.

Le numéro 99999 décrit un toponyme sans adresse et permet l'absence d'UUID
d'adresse ; un identifiant d'adresse superflu y est ignoré lors de la construction
des objets. Le zéro est un numéro ordinaire. Un numéro vide avec un identifiant
d'adresse décrit une adresse sans numéro, distincte du zéro. Sans cet identifiant,
il décrit uniquement un toponyme. `cle_interop` n'est pas obligatoire.

Les colonnes d'identifiants peuvent être absentes ou vides : le parser conserve
cet état pour que le writer choisisse le mode d'intégration pour le fichier entier.
Le parser ne consulte pas l'historique des communes. Le writer refuse le repli
lorsqu'une commune a déjà intégré une BAL avec cycle de vie ; il ne publie des
Ban-ID que pour les objets effectivement enregistrés avec ce cycle de vie.

Ces contrôles ne constituent pas une validation exhaustive du schéma AITF.
L'intégration par la BAN accepte notamment le zéro et l'absence de numéro pour
représenter la réalité du terrain, même lorsque les règles de production du
format sont plus strictes. Les cellules source sont conservées sans fabriquer
de zéro ni d'identifiant manquant.

Le parser conserve les cellules sous forme de chaînes, notamment coordonnées,
dates, certification et parcelles. Les indices `__balRowIndex` commencent à zéro.
Il accepte une chaîne CSV ou un flux Node et retire le BOM initial. Les cellules
multilignes et les séparateurs sont interprétés par Papa Parse.

Une erreur empêche la publication de la BAL parsée. Le consommateur n'acquitte
qu'après publication ; les erreurs de lecture, de validation ou de publication
sont transmises au mécanisme de rejet RabbitMQ.

## Vérification locale

Depuis la racine du dépôt, avec les versions de Node.js et pnpm indiquées dans
`.nvmrc` et `package.json` :

```sh
pnpm --filter @ban/bal-parser test
pnpm --filter @ban/rabbitmq --filter @ban/config build
pnpm --filter @ban/bal-parser build
pnpm --filter @ban/bal-parser typecheck
```

Les tests unitaires ne nécessitent ni broker ni base de données. Le démarrage réel
utilise la configuration RabbitMQ décrite dans le [guide du dépôt](../../RABBITMQ.md).
Le parser continue à retourner toutes les lignes en mémoire ; cette adaptation du
format ne constitue pas un traitement de fichiers massifs par lots.

Références : [schéma BAL 1.5](https://github.com/aitf-sig-topo/voies-adresses/blob/master/schemas/v1.5/bal_schema_v1.5.json)
et [cas d'adresse et de toponyme sans adresse](https://github.com/aitf-sig-topo/voies-adresses/blob/master/schemas/v1.5/README.md).
