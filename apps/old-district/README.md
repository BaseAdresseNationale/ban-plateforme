# old-district

Enrichit les adresses avec le nom et le code de leur ancienne commune, à partir
du référentiel SQLite de `@ban-team/gazetteer`.

Node.js 24+ et pnpm 10.12.4 sont requis. Depuis la racine du dépôt :

```sh
# Vérifier la structure et l'intégrité de la base sans connexion à RabbitMQ.
pnpm --filter @ban/old-district gazetteer:check
```

Le service charge le `.env` racine, sans écraser les variables déjà fournies par
l'environnement. `GAZETTEER_DB_PATH` désigne le fichier ; les chemins relatifs
sont résolus depuis la racine du service, indépendamment du répertoire courant.
Par défaut : `apps/old-district/data/gazetteer.sqlite`.

Le contrôle ouvre SQLite en lecture seule et vérifie l'index, les contours et,
si `GAZETTEER_SHA256` est renseigné, l'empreinte du fichier. Il ne crée ni ne
répare de base. Le service initialise le Gazetteer avant de se connecter à
RabbitMQ. Une erreur laisse `old-district` indisponible ; les autres services
peuvent continuer et produire des résultats partiels, sans rattrapage automatique.
