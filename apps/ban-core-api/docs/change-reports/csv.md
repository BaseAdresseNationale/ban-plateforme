# Format CSV de signalement

Ce format propose des créations, modifications ou désactivations d'objets BAN. Il reprend
les noms BAL 1.5 et accepte les alias BAL 1.4 utiles aux fichiers existants. Un import
enregistre des signalements en attente ; il ne modifie aucun objet BAN actif.

## Structure du fichier

Utiliser UTF-8, le point-virgule comme séparateur et le point comme séparateur décimal.
Le BOM UTF-8 est accepté. L'ordre des colonnes est libre et les colonnes inconnues sont
ignorées. Les en-têtes dupliqués, lignes de longueur incorrecte et guillemets non fermés
sont des erreurs. La limite est de 20 Mio, 100 000 lignes et 1 000 signalements par import.

Un fichier peut contenir plusieurs communes et plusieurs types d'objets. Il ne faut
pas recopier toute une BAL : seuls les objets visés par une proposition sont transmis.
Les objets absents du fichier ne sont jamais désactivés implicitement.

## Identifier la cible et le destinataire

| Colonne | Utilisation |
| --- | --- |
| `id_ban_commune` | UUIDv4 de la commune destinataire, obligatoire sur chaque ligne |
| `id_ban_toponyme` | UUIDv4 du toponyme visé ou du toponyme principal de l'adresse |
| `id_ban_adresse` | UUIDv4 de l'adresse visée |

Le plus précis des identifiants renseignés détermine la cible : adresse, sinon toponyme,
sinon commune. Pour viser la commune, laisser les deux autres identifiants vides.
Pour viser un toponyme, laisser l'identifiant d'adresse vide. Pour une création, fournir
les UUIDv4 proposés ; ils ne deviennent pas des objets BAN lors de l'import.
Les identifiants de ciblage ne peuvent pas contenir le marqueur `#`.

## Décrire le signalement

| Colonne | Obligatoire | Signification |
| --- | --- | --- |
| `ban_report_operation` | Oui | `create`, `update` ou `disable` |
| `ban_report_external_ref` | Non | Référence du signalement dans le logiciel transmetteur, au plus 255 caractères |
| `ban_report_author` | Non | Auteur déclaré en texte libre, au plus 1 024 caractères |
| `ban_report_date` | Non | Date de création déclarée du signalement, ISO 8601 avec fuseau |

Exemple de date : `2026-11-17T10:00:00+01:00`. La plateforme conserve séparément sa date
de réception. L'auteur peut être une référence utilisateur, un nom, une adresse mail ou
un organisme ; ce champ ne constitue pas une identité vérifiée.

La source principale provient exclusivement du token d'accès. Elle est enregistrée
côté BAN et ne doit pas figurer dans le CSV : les colonnes `ban_report_source`,
`ban_report_source_id` et `ban_report_source_secondary` sont rejetées. Ne placer aucun
token dans le fichier. La colonne BAL historique `source`, si elle est présente, est
ignorée par le traitement des signalements.

Plusieurs positions d'un même signalement portent la même référence externe et les mêmes
métadonnées. Sans référence externe, les lignes de même type, UUID cible et opération
sont regroupées au sein de l'import. Pour proposer plusieurs signalements distincts sur
le même objet, fournir des références différentes. Une référence externe partagée entre
cibles ou métadonnées incompatibles invalide le groupe entier.

L'identité de retransmission est constituée de la source principale et de la référence
externe ; le renouvellement du token ne la modifie pas. Les lignes ne sont pas dédupliquées
individuellement : plusieurs lignes peuvent légitimement décrire un seul signalement.

## Cellules présentes absentes ou masquées

| Contenu | Interprétation |
| --- | --- |
| Colonne absente de l'en-tête | Champ non concerné |
| Cellule contenant exactement `#` | Champ non concerné sur cette ligne |
| Cellule vide | Effacement demandé si autorisé, sinon erreur |
| Cellule contenant `\#` | Valeur littérale `#` |
| Autre valeur | Valeur proposée |

Le caractère spécial est la cellule entière `#`. `Maison #12` est du texte ordinaire.
Les guillemets CSV n'échappent pas le marqueur : utiliser `\#` pour le proposer littéralement.
Ces conventions concernent les colonnes métier ; les métadonnées de signalement ne sont
pas masquables. Une métadonnée facultative vide est simplement absente.

Pour `disable`, seuls les identifiants et métadonnées sont interprétés ; les autres
cellules vides ne demandent pas d'effacements supplémentaires.

## Colonnes métier

| Colonne | Objet | Règle |
| --- | --- | --- |
| `commune_nom` et `commune_nom_<langue>` | Commune | Libellés proposés |
| `commune_insee` | Commune | Code sur cinq caractères |
| `toponyme` et `toponyme_<langue>` | Toponyme | Libellés proposés ; alias 1.4 `voie_nom` et `voie_nom_<langue>` |
| `lieudit_complement_nom` et variantes de langue | Adresse | Libellés propres complémentaires |
| `numero` | Adresse | Entier positif ; vide interdit ; `99999` réservé aux toponymes sans adresse |
| `suffixe` | Adresse | Vide efface le suffixe |
| `certification_commune` | Adresse | `0` ou `1` ; alias `false` et `true` acceptés pour 1.4 |
| `id_ban_toponymes_secondaires` | Adresse | UUIDv4 séparés par `\|` ; vide retire tous les rattachements secondaires |
| `ban_code_postal` | Adresse | Une chaîne de cinq chiffres ; vide retire le code postal |
| `id_ban_commune_historique` | Tous | UUIDv4 historique ; vide retire le lien |
| `commune_deleguee_insee` | Tous | Code historique sur cinq caractères ; vide le retire |
| `date_der_maj` | Tous | Date métier de l'objet, distincte de `ban_report_date` |

Si `toponyme` figure dans l'en-tête, il est prioritaire sur l'alias `voie_nom`, y compris
si sa cellule vaut `#`. Le suffixe de langue est un code ISO ou une étiquette IETF. La
langue par défaut est le français ; une colonne suffixée `_fra` est ignorée lorsqu'elle
duplique cette langue. Une langue absente ou masquée est conservée ; une traduction vide
demande l'effacement de cette seule langue. La suppression de tous les libellés d'une
commune ou d'un toponyme rend la proposition inexploitable et sera signalée.

Les valeurs répétées d'un même objet sont traitées dans l'ordre du fichier. La dernière
valeur fournie prévaut pour un attribut scalaire ou une langue, conformément au wiki
BAL. Une valeur masquée ne remplace jamais une valeur précédemment fournie.

`date_der_maj` accepte la date BAL 1.5 `AAAA-MM-JJ` ou un horodatage ISO du jeu 1.4.
Elle est normalisée en UTC ; une date civile devient minuit UTC. Il ne s'agit ni de la
date de réception ni d'un identifiant de version de la BAN.

Les colonnes de catégorie et de source du nom/de la position ne font pas partie de cette
version. Il n'y a pas de colonne `ban_report_fields`, `ban_report_base_version` ou
`ban_report_positions_complete`.

## Localisation et multiposition

Les coordonnées canoniques sont WGS84 : `long` et `lat` doivent être fournies ensemble,
dans les limites respectives de longitude et latitude. Les colonnes `x` et `y`, si
fournies, sont contrôlées comme une paire numérique ; elles ne servent pas à recalculer
automatiquement WGS84. Le contenu d'origine de l'import est conservé côté traitement.
Des coordonnées projetées seules ne suffisent pas à proposer une localisation.

Pour une adresse, `position` doit être renseigné avec les coordonnées. Les valeurs BAL
`entrée`, `bâtiment`, `cage d’escalier`, `logement`, `service technique`, `délivrance postale`,
`parcelle`, `segment`, `autre` sont normalisées vers le vocabulaire BAN du contrat JSON.
Pour un toponyme, la géométrie est unique et les coordonnées vides demandent son effacement.

| Lignes renseignant la localisation pour une adresse | Effet proposé |
| --- | --- |
| Aucune, localisation absente ou masquée | Conserver les positions existantes |
| Une | Modifier la position principale et conserver les positions secondaires |
| Deux ou plus | Décrire l'ensemble des positions souhaitées ; les positions omises sont proposées à la suppression |

Pour une création, les lignes définissent les positions initiales. Les positions
identiques restent conservées en doublon. Une seule ligne ne permet pas de supprimer les
positions secondaires ni de modifier isolément une position secondaire.

`ban_position_principale` est facultatif : une ligne marquée `1` devient principale,
sinon la première position fournie l'est par défaut. `0`, vide ou `#` ne sélectionne
pas une principale explicitement. Plusieurs lignes marquées `1` constituent une erreur.
Les autres positions conservent leur ordre relatif.

## Exemples

Proposer uniquement une renumérotation, avec les UUID fictifs de Cocorico :

```csv
id_ban_commune;id_ban_toponyme;id_ban_adresse;numero;ban_report_operation;ban_report_external_ref
e2b5c142-3eb3-4d07-830a-3d1a59195dfd;787ca7cf-8072-47ae-a8c6-98a62a8dd90c;d19b14c9-d9d0-478f-b741-c973d05c343f;3;update;cocorico-renumerotation
```

Une désactivation peut utiliser le même en-tête : laisser `numero` vide et fournir
`disable`. Pour modifier un suffixe dans un fichier comprenant `numero`, mettre `#`
dans `numero` si celui-ci n'est pas concerné.

Les fixtures complètes se trouvent dans
`apps/bal-parser/src/reports/fixtures/` : références BAL 1.4, fichier original, corrections
validées et variante de signalements suivant les conventions 1.5.

## Erreurs et suivi

Le rapport d'import distingue les lignes rejetées et les signalements enregistrés. Une
erreur de groupe invalide toutes ses lignes sans empêcher les autres groupes valides.
Les numéros de ligne CSV incluent l'en-tête : le premier enregistrement est ligne 2.
Les erreurs n'exposent pas les valeurs fournies dans les cellules.

Les formats JSON et NDJSON utilisent `ReportSubmission`. Le CSV est normalisé vers ce
contrat ; il ne passe pas par les enrichissements ni l'écriture d'une BAL complète.
Les exports NDJSON dédiés peuvent être réimportés : la proposition originale contenue
dans `submission` est utilisée, mais la source principale est toujours celle du token
courant. Un flux exporté sans clôture ou avec un compteur incohérent est refusé.
