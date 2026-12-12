#!/usr/bin/env bash
# PostgreSQL local SANS Docker (secours pour les machines sans daemon Docker, ex. sessions cloud).
# Usage : tools/scripts/pg-local.sh start|stop|status   (root requis si l'utilisateur courant est root)
# Écoute sur 127.0.0.1:5432 uniquement ; identifiants factices de dev (doc 14 § 1).
set -euo pipefail

PGBIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)"
DATA="${VINBET_PGDATA:-/var/tmp/vinbet-pgdata}"
RUN_AS=()
if [ "$(id -u)" = "0" ]; then RUN_AS=(runuser -u postgres --); fi

case "${1:-}" in
  start)
    if [ ! -d "$DATA" ]; then
      mkdir -p "$DATA" && { [ "$(id -u)" = "0" ] && chown postgres:postgres "$DATA"; } || true
      "${RUN_AS[@]}" "$PGBIN/initdb" -D "$DATA" -U postgres --auth-local=trust --auth-host=scram-sha-256 >/dev/null
    fi
    if ! "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
      "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$DATA" -o "-c listen_addresses=127.0.0.1 -c port=5432 -c unix_socket_directories=/tmp" -l "$DATA/server.log" -w start
    fi
    psql_admin() { "${RUN_AS[@]}" "$PGBIN/psql" -h /tmp -U postgres -v ON_ERROR_STOP=1 -tAc "$1"; }
    psql_admin "SELECT 1 FROM pg_roles WHERE rolname='vinbet'" | grep -q 1 || psql_admin "CREATE ROLE vinbet LOGIN PASSWORD 'vinbet'"
    # CREATEDB : nécessaire à dbmate (création/suppression de bases). Pas de SUPERUSER.
    psql_admin "ALTER ROLE vinbet CREATEDB"
    for db in vinbet vinbet_test; do
      psql_admin "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 || psql_admin "CREATE DATABASE $db OWNER vinbet"
    done
    echo "PostgreSQL prêt sur 127.0.0.1:5432 (bases vinbet, vinbet_test)"
    ;;
  stop) "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$DATA" -m fast stop ;;
  status) "${RUN_AS[@]}" "$PGBIN/pg_ctl" -D "$DATA" status ;;
  *) echo "Usage : $0 start|stop|status" >&2; exit 2 ;;
esac
