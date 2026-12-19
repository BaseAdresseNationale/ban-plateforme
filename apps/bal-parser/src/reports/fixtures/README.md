# Fixtures Cocorico

Ces données sont fictives et proviennent des deux CSV fournis pour le cadrage des
signalements. Elles ne doivent pas être soumises à une instance de production.

- `bal-cocorico-reference.1.4.csv` reprend le fichier BAL de référence : 34 lignes,
  21 adresses et 16 toponymes, dont deux adresses à deux positions.
- `reports-cocorico-original.1.4.csv` conserve le fichier de propositions original.
- `reports-cocorico-corrected.1.4.csv` applique les trois corrections convenues :
  conservation de l'UUID de l'adresse renumérotée de 2 à 3 ; réparation de la variante
  de l'UUID de la nouvelle adresse ; création du toponyme avant son adresse.
- `reports-cocorico.1.5.csv` dérive de cette version corrigée et ajoute le contrat de
  signalement : opérations explicites, dates, références externes et auteur fictif,
  colonnes métier retenues, alias `toponyme`, certification 0/1 et dates métier civiles.

La variante 1.5 contient sept signalements : deux renumérotations, un renommage de
toponyme, une création de toponyme liée à une création d'adresse et deux désactivations.
Pour les trois modifications de noms/numéros, les positions de contexte sont masquées
avec `#` : aucune correction de localisation n'est demandée par ces scénarios.

Les coordonnées et codes fictifs ne constituent pas une référence géographique réelle.
Les tests complémentaires de communes, cellules vides, langues et multiposition sont
construits dans les tests unitaires avec des identifiants fictifs.
