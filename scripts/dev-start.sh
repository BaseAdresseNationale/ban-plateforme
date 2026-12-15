#!/usr/bin/env bash
set -euo pipefail

# chemin du script courant
SCRIPTPATH="$( cd -- "$(dirname "$0")" >/dev/null 2>&1 ; pwd -P )"

# Chargement des variable d'environnement depuis le fichier .env
if [ -f "$SCRIPTPATH/../.env" ]; then
  # Propagation de l'échec du chargeur sans variable tampon dans l'environnement.
  eval "$(node "$SCRIPTPATH/load-env.mjs" "$SCRIPTPATH/../.env" || printf '\nexit 1\n')"
fi

# lancement du script dev-infra-up.sh
bash "$SCRIPTPATH/dev-infra-up.sh"

echo "🚀 - Démarrage des services Node en mode dev…"
pnpm --recursive --parallel run dev || true
