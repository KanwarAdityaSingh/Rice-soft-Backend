#!/usr/bin/env bash
# Replace local Postgres DB (DB_NAME in .env) with a prod snapshot. Prod: read-only pg_dump only.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$ROOT/scripts/rice-prod.zsh"

DUMP="${DUMP:-$ROOT/.local-prod-sync.dump}"

DB_HOST="$(grep '^DB_HOST=' "$ROOT/.env" | cut -d= -f2-)"
DB_PORT="$(grep '^DB_PORT=' "$ROOT/.env" | cut -d= -f2-)"
DB_NAME="$(grep '^DB_NAME=' "$ROOT/.env" | cut -d= -f2-)"
DB_USER="$(grep '^DB_USER=' "$ROOT/.env" | cut -d= -f2-)"
export PGPASSWORD="$(grep '^DB_PASSWORD=' "$ROOT/.env" | cut -d= -f2-)"

if [ -z "$DB_NAME" ] || [ "$DB_NAME" = "postgres" ]; then
  echo "Refusing to sync into system database. Set DB_NAME in .env to your local app database." >&2
  exit 1
fi

echo "→ Dumping prod (pg_dump via k8s, no writes on prod)…"
_rice_ssh "set -euo pipefail
POD=\$(sudo kubectl -n rice get pods -l app=postgres -o jsonpath='{.items[0].metadata.name}')
DB=\$(sudo kubectl -n rice get secret postgres-secret -o jsonpath='{.data.POSTGRES_DB}' | base64 -d)
USER=\$(sudo kubectl -n rice get secret postgres-secret -o jsonpath='{.data.POSTGRES_USER}' | base64 -d)
sudo kubectl -n rice exec \"\$POD\" -- pg_dump -U \"\$USER\" -d \"\$DB\" -Fc --no-owner --no-acl
" > "$DUMP"

DB_OWNER="$(psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d postgres -tAc \
  "SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_database WHERE datname = '$DB_NAME'" 2>/dev/null | tr -d '[:space:]' || true)"

RECREATE_AS="${LOCAL_DB_OWNER:-${DB_OWNER:-$DB_USER}}"

echo "→ Recreating local database: $DB_NAME (as role: $RECREATE_AS)"
dropdb -h "$DB_HOST" -p "$DB_PORT" -U "$RECREATE_AS" --if-exists "$DB_NAME"
createdb -h "$DB_HOST" -p "$DB_PORT" -U "$RECREATE_AS" "$DB_NAME"

if [ "$RECREATE_AS" != "$DB_USER" ]; then
  psql -h "$DB_HOST" -p "$DB_PORT" -U "$RECREATE_AS" -d "$DB_NAME" -v ON_ERROR_STOP=1 <<SQL
GRANT ALL PRIVILEGES ON DATABASE $DB_NAME TO $DB_USER;
GRANT ALL ON SCHEMA public TO $DB_USER;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO $DB_USER;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO $DB_USER;
SQL
fi

echo "→ Restoring prod snapshot into ${DB_NAME}..."
pg_restore -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" --no-owner --no-acl "$DUMP"

psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -c \
  "SELECT COUNT(*) AS inward_slip_lots FROM inward_slip_lots; SELECT COUNT(*) AS kaantas FROM kaantas;"

echo "✓ Local $DB_NAME now matches prod snapshot. Prod was not modified."