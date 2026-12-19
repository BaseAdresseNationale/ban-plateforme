#!/usr/bin/env bash
set -euo pipefail

version_file="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)/.nvmrc"
version="$(cat "$version_file")"
version="${version%$'\r'}"

if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Erreur: .nvmrc doit contenir une version Node.js exacte (majeure.mineure.correctif)." >&2
  exit 1
fi

printf '%s\n' "$version"
