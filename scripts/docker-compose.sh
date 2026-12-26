#!/usr/bin/env bash
# Contrôles communs aux lanceurs, avant tout arrêt de la pile existante.
check_shared_env() {
  if grep -Eq '^[[:space:]]*(export[[:space:]]+)?POSTAL_CODE_ADMIN_TOKEN[[:space:]]*=' "$1"; then
    echo "Réserver POSTAL_CODE_ADMIN_TOKEN au processus postal, hors du fichier partagé." >&2
    return 1
  fi
}

readonly gazetteer=apps/old-district/data/gazetteer.sqlite
check_gazetteer_file() {
  if [[ -d apps/old-district && (! -f "$gazetteer" || ! -s "$gazetteer" || ! -r "$gazetteer") ]]; then
    echo "Gazetteer manquant, illisible ou vide dans $gazetteer." >&2
    return 1
  fi
}

check_gazetteer_image() {
  [[ -d apps/old-district ]] || return 0
  # Même utilisateur, pilote natif et index que le consommateur, sans accès à RabbitMQ.
  if ! docker run --rm --pull never --network none \
    --mount "type=bind,source=$PWD/$gazetteer,target=/app/data/gazetteer.sqlite,readonly" \
    --entrypoint node "$1" --input-type=module -e '
      import { createGazetteer } from "@ban-team/gazetteer"
      await createGazetteer({ dbPath: "./data/gazetteer.sqlite" })
    ' >/dev/null 2>&1; then
    echo "Impossible de charger l’index Gazetteer dans l’image old-district." >&2
    return 1
  fi
}

# Nom réellement retenu par Compose, y compris si plusieurs répertoires visent le même projet.
compose_project() {
  local project
  project=$(docker compose -f "$1" config --format yaml | sed -nE 's/^name: "?([a-z0-9][a-z0-9_-]*)"?$/\1/p') || return 1
  [[ "$project" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || return 1
  echo "$project"
}

# Empêcher le remplacement silencieux d'un ancien courtier à volume anonyme.
check_rabbitmq_storage() {
  local file="${1:-$GEN_COMPOSE}" id identity host project volume target
  target=$(compose_project "$file") || return 1
  id=$(docker compose -f "$file" ps --all --quiet rabbitmq) || return 1
  if [[ -z "$id" ]]; then echo "$target:"; return 0; fi
  identity=$(docker inspect --format '{{.Config.Hostname}} {{index .Config.Labels "com.docker.compose.project"}} {{range .Mounts}}{{if eq .Destination "/var/lib/rabbitmq"}}{{.Name}}{{end}}{{end}}' "$id") || return 1
  read -r host project volume <<< "$identity"
  if [[ "$host" != rabbitmq || "$project" != "$target" || "$volume" != "${project}_rabbitmq_data" ]]; then
    echo "Stockage RabbitMQ incompatible. Préserver les files avant la bascule (voir RABBITMQ.md)." >&2
    return 1
  fi
  echo "$target:$id"
}

# Même exclusion pour apply et down, y compris entre les lanceurs local et production.
lock_deployment() {
  local project
  project=$(compose_project "$1") || return 1
  deployment_lock="${TMPDIR:-/tmp}/ban-deploy-$project.lock"
  if ! mkdir -m 700 -- "$deployment_lock" 2>/dev/null; then
    echo "Verrou de déploiement indisponible pour le projet $project. Voir RABBITMQ.md." >&2
    return 1
  fi
  trap 'if [[ "$COMMAND" == apply ]]; then rm -f -- "$candidate"; fi; rmdir -- "$deployment_lock"' EXIT
  checked_broker=$(check_rabbitmq_storage "$1")
  [[ "$checked_broker" == "$project:"* ]]
}

prepare_plan() {
  candidate=$(mktemp "./$GEN_COMPOSE.XXXXXX")
  trap 'rm -f -- "$candidate"' EXIT
  generate_compose "${SERVICES[@]}" > "$candidate"
  docker compose -f "$candidate" config --quiet
  lock_deployment "$candidate"
}

# Après les téléchargements ou la compilation, vérifier le plan qui va réellement être arrêté.
replace_plan() {
  local previous="$candidate" current
  if [[ -f "$GEN_COMPOSE" ]]; then previous="$GEN_COMPOSE"; fi
  current=$(check_rabbitmq_storage "$previous")
  if [[ "$current" != "$checked_broker" ]]; then
    echo "Projet ou instance RabbitMQ modifié pendant la préparation. Bascule annulée." >&2
    return 1
  fi
  if [[ "$previous" == "$GEN_COMPOSE" ]]; then
    docker compose -f "$GEN_COMPOSE" down --remove-orphans
  fi
  mv "$candidate" "$GEN_COMPOSE"
}
