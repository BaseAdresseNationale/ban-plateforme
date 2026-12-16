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

- UUID de commune et de toponyme présents et valides ;
- nom principal non vide ;
- numéro écrit en chiffres, entier compris entre 1 et 99999 ;
- UUID d'adresse présent et valide pour les numéros ordinaires.

Le numéro 99999 décrit un toponyme sans adresse et permet l'absence d'UUID
d'adresse. `cle_interop` n'est pas obligatoire. Ces contrôles ne constituent pas
une validation exhaustive du schéma AITF.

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
