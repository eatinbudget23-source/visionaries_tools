#!/usr/bin/env bash
# Starts a throwaway Postgres for tests and local development. Data lives in .pgdata.
set -euo pipefail
cd "$(dirname "$0")/.."
bin=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}
data=${PGDATA_DIR:-$PWD/.pgdata}
run() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
if [ ! -f "$data/PG_VERSION" ]; then
  mkdir -p "$data"
  [ "$(id -u)" = 0 ] && chown postgres "$data"
  run "$bin/initdb" -D "$data" -U postgres --auth=trust >/dev/null
fi
run "$bin/pg_ctl" -D "$data" -o "-p 54329 -k /tmp -c listen_addresses=127.0.0.1 -c fsync=off" -l /tmp/studio-pg.log -w start
