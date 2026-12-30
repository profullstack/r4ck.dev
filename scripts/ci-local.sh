#!/usr/bin/env bash
# The steps of .github/workflows/ci.yml on this machine, against a throwaway
# Postgres 17 container that is removed afterwards. For when Actions cannot run:
#
#   scripts/ci-local.sh                      # from a checkout of the commit
#   gh-local-gate -- scripts/ci-local.sh     # the same, posted as a commit status
#
# Needs bun and docker. Touches no other container and no other database.
set -euo pipefail
cd "$(dirname "$0")/.."

name="r4ck-ci-$$"
user=r4ck
pass=r4ck
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

# -P picks a free host port; the data lives in memory and goes with the container.
docker run -d --rm --name "$name" --memory 512m --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER="$user" -e POSTGRES_PASSWORD="$pass" -e POSTGRES_DB=r4ck \
  -p 127.0.0.1::5432 postgres:17-alpine >/dev/null
port=$(docker port "$name" 5432/tcp | head -n1 | sed 's/.*://')
for _ in $(seq 1 60); do
  docker exec "$name" pg_isready -U "$user" >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$name" pg_isready -U "$user" >/dev/null

bun install --ignore-scripts
bun run lint
bun apps/web/build-client.js
host="127.0.0.1:$port"
DATABASE_URL="postgres://$user:$pass@$host/r4ck" SITE_URL=http://localhost:3000 NODE_ENV=test bun test
