#!/usr/bin/env bash
# La valeur exportée avant le chargement du fichier commun reste prioritaire.
unset report_override
if [[ -n "${BAN_REPORT_ENABLED+x}" ]]; then report_override=$BAN_REPORT_ENABLED; fi

select_report() {
  case "${report_override-${BAN_REPORT_ENABLED-0}}" in
    0) ;;
    1) with_report=true ;;
    *) echo "BAN_REPORT_ENABLED doit valoir 0 ou 1." >&2; return 1 ;;
  esac
  if $with_report; then check_report_config; fi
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
  project=$(compose_project "$1")
  deployment_lock="${TMPDIR:-/tmp}/ban-deploy-$project.lock"
  if ! mkdir -m 700 -- "$deployment_lock" 2>/dev/null; then
    echo "Verrou de déploiement indisponible pour le projet $project. Voir RABBITMQ.md." >&2
    return 1
  fi
  trap 'if [[ "$COMMAND" == apply ]]; then rm -f -- "$candidate"; fi; rmdir -- "$deployment_lock"' EXIT
  checked_broker=$(check_rabbitmq_storage "$1")
  [[ "$checked_broker" == "$project:"* ]]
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

# Le fichier env_file des applications est partagé avec les autres services.
check_report_env_file() {
  if grep -Eq '^[[:space:]]*(export[[:space:]]+)?(BAN_REPORT_(PG_URL|WORKER_PG_URL|RABBITMQ_USER|RABBITMQ_PASSWORD|URL|INTERNAL_TOKEN|LOOKUP_MONGO_URI|ACCOUNTS_FILE|WEBHOOK_EXCEPTIONS_FILE)|BAN_API_AUTHORIZED_TOKENS)[[:space:]]*=[[:space:]]*[^[:space:]#]' "$1"; then
    echo "Réserver la configuration privée des alertes au lanceur, hors du fichier partagé." >&2
    return 1
  fi
}

# N'accepter que des identités explicites et des paramètres sans effet sur le rôle ou la cible.
check_report_roles() {
  local url role target api server
  local parameter='(schema|sslmode|connect_timeout|application_name)=[a-zA-Z0-9_.-]+'
  local pattern='^postgres(ql)?://([a-zA-Z0-9_.-]{1,63}):[^@/?#[:space:]]+@([a-zA-Z0-9_.:-]+/[a-zA-Z0-9_.-]+)'
  pattern+="([?]$parameter(&$parameter)*)?$"
  for url in "${PG_URL:-}" "${BAN_REPORT_PG_URL:-}" "${BAN_REPORT_WORKER_PG_URL:-}"; do
    [[ "$url" =~ $pattern ]] || return 1
    role=${BASH_REMATCH[2]}
    if [[ -z "${target:-}" ]]; then
      target=${BASH_REMATCH[3]}
      api=$role
    else
      [[ "${BASH_REMATCH[3]}" == "$target" && "$role" != "$api" && "$role" != "$PG_USER" &&
         "$role" != "${server:-}" ]] || return 1
      server=$role
    fi
  done
  [[ -n "${RABBITMQ_PASSWORD:-}" && -n "${BAN_REPORT_RABBITMQ_USER:-}" &&
     -n "${BAN_REPORT_RABBITMQ_PASSWORD:-}" && "$BAN_REPORT_RABBITMQ_USER" != "$RABBITMQ_USER" &&
     "$BAN_REPORT_RABBITMQ_PASSWORD" != "$RABBITMQ_PASSWORD" ]]
}

check_report_config() {
  if [[ ! -d apps/ban-report || ! -d apps/ban-core-api ]]; then
    echo "Applications ban-report et ban-core-api requises." >&2
    return 1
  fi
  local file
  for file in "${BAN_REPORT_ACCOUNTS_FILE:-}" "${BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE:-}"; do
    if [[ -n "$file" && ( "$file" != /* || ! -f "$file" || ! -r "$file" ) ]]; then
      echo "Fichier d’alertes illisible ou chemin non absolu." >&2
      return 1
    fi
  done
  if [[ -n "${BAN_REPORT_LOOKUP_MONGO_URI:-}${BAN_REPORT_LOOKUP_MONGO_DB:-}${API_DEPOT_URL:-}" ]]; then
    if [[ ! "${BAN_REPORT_LOOKUP_MONGO_URI:-}" =~ ^mongodb(\+srv)?://.+ ||
          ! "${BAN_REPORT_LOOKUP_MONGO_DB:-}" =~ ^[a-zA-Z0-9_-]{1,63}$ ||
          ! "${API_DEPOT_URL:-}" =~ ^https?://[^/@?#[:space:]]+(/[^?#[:space:]]*)?$ ]]; then
      echo "Configuration des statuts communaux incomplète ou invalide." >&2
      return 1
    fi
  fi
  # Le plan peut être consulté sans charger les secrets de production.
  if [[ "$COMMAND" != apply ]]; then return 0; fi
  if ! check_report_roles; then
    echo "Vérifier la base commune et les comptes distincts PostgreSQL et RabbitMQ des alertes." >&2
    return 1
  fi
  if [[ ! "${BAN_REPORT_INTERNAL_TOKEN:-}" =~ ^[a-zA-Z0-9_-]{32,128}$ ||
        "$BAN_REPORT_INTERNAL_TOKEN" == "${DISTRICT_ADMIN_INTERNAL_TOKEN:-}" ||
        ! "${BAN_API_AUTHORIZED_TOKENS:-}" =~ ^[^,[:space:]]{36}(,[^,[:space:]]{36})*$ ]]; then
    echo "Jetons des alertes manquants ou invalides." >&2
    return 1
  fi
  case ",$BAN_API_AUTHORIZED_TOKENS," in
    *",$BAN_REPORT_INTERNAL_TOKEN,"*) echo "Le jeton interne doit être distinct." >&2; return 1 ;;
  esac
}

# Écriture dans le bloc environment de ban-core-api.
report_api_environment() {
  cat <<'YAML'
      PG_URL: ${PG_URL}
      BAN_REPORT_ENABLED: "1"
      BAN_REPORT_URL: http://ban-report:3000
      BAN_REPORT_INTERNAL_TOKEN: ${BAN_REPORT_INTERNAL_TOKEN}
      BAN_API_AUTHORIZED_TOKENS: ${BAN_API_AUTHORIZED_TOKENS}
YAML
  if [[ -n "${BAN_REPORT_ACCOUNTS_FILE:-}" ]]; then
    echo '      BAN_REPORT_ACCOUNTS_FILE: /run/ban/accounts.json'
    report_mount BAN_REPORT_ACCOUNTS_FILE accounts
  fi
}

report_mount() {
  cat <<YAML
    volumes:
      - type: bind
        source: \${$1}
        target: /run/ban/$2.json
        read_only: true
        bind:
          create_host_path: false
YAML
}

# Le producteur doit suivre le choix effectif, même si le fichier commun indique l’inverse.
report_merger_environment() {
  if $with_report; then
    cat <<'YAML'
    environment:
      - BAN_REPORT_ENABLED=1
      - BAN_REPORT_NAMESPACE
      - BAN_REPORT_EXCHANGE
YAML
  elif [[ "${BAN_REPORT_ENABLED-0}" != 0 ]]; then
    echo '    environment:'
    echo '      - BAN_REPORT_ENABLED=0'
  fi
}

# Même image, deux processus et deux listes de variables autorisées.
report_services() {
  local role
  for role in ban-report ban-report-worker; do
    cat <<YAML
  $role:
    image: $1
    restart: unless-stopped
    networks: [ban-network]
    depends_on:
      postgres: {condition: service_healthy}
YAML
    if [[ "$role" == ban-report ]]; then
      cat <<'YAML'
    command: ["node", "dist/index.js"]
    environment:
      - PG_URL=${BAN_REPORT_PG_URL}
      - BAN_REPORT_ENABLED=1
      - BAN_REPORT_INTERNAL_TOKEN
      - BAN_REPORT_HOST=0.0.0.0
      - BAN_REPORT_PORT=3000
      - BAN_REPORT_LOOKUP_MONGO_URI
      - BAN_REPORT_LOOKUP_MONGO_DB
      - API_DEPOT_URL
YAML
    else
      cat <<'YAML'
      rabbitmq: {condition: service_healthy}
    command: ["node", "dist/worker.js"]
    stop_grace_period: 60s
    environment:
      - PG_URL=${BAN_REPORT_WORKER_PG_URL}
      - BAN_REPORT_ENABLED=1
      - RABBITMQ_HOST=rabbitmq
      - RABBITMQ_PORT=5672
      - RABBITMQ_USER=${BAN_REPORT_RABBITMQ_USER}
      - RABBITMQ_PASSWORD=${BAN_REPORT_RABBITMQ_PASSWORD}
      - RABBITMQ_VHOST
      - BAN_REPORT_NAMESPACE
      - BAN_REPORT_EXCHANGE
YAML
    fi
    if [[ -n "${BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE:-}" ]]; then
      echo '      - BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE=/run/ban/exceptions.json'
      report_mount BAN_REPORT_WEBHOOK_EXCEPTIONS_FILE exceptions
    fi
  done
}
