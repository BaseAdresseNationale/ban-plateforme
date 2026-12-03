#!/usr/bin/env bash
set -euo pipefail

# chemin du script courant
SCRIPTPATH="$( cd -- "$(dirname "$0")" >/dev/null 2>&1 ; pwd -P )"

# Node charge dotenv sans écraser l'environnement et conserve les chemins avec espaces.
exec node --env-file-if-exists="$SCRIPTPATH/../.env" "$SCRIPTPATH/dev-start.mjs"
