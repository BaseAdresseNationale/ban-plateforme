#!/usr/bin/env bash
set -euo pipefail

# chemin du script courant
SCRIPTPATH="$( cd -- "$(dirname "$0")" >/dev/null 2>&1 ; pwd -P )"

# Chargement des variable d'environnement depuis le fichier .env
if [ -f "$SCRIPTPATH/../.env" ]; then
  # Propagation de l'échec du chargeur sans variable tampon dans l'environnement.
  eval "$(node "$SCRIPTPATH/load-env.mjs" "$SCRIPTPATH/../.env" || printf '\nexit 1\n')"
fi

# Préparation Gazetteer au premier plan, puis lancement de l'infrastructure et des services.
exec node "$SCRIPTPATH/dev-start.mjs"
