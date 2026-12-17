#!/bin/bash
# Source must be the disposable project used by examples.cjs.
set -euo pipefail
umask 077
dir=$(mktemp -d)
source_project=${COMPOSE_PROJECT_NAME:?}
export BUILDX_CONFIG=${BUILDX_CONFIG:-$dir/buildx}
docker compose exec -T db pg_dump -U axon -Fc axon > "$dir/axon.dump"
docker compose exec -T api node portable.cjs export "$(node -p 'JSON.parse(require("fs").readFileSync(process.env.PROOF)).w')" > "$dir/workspace.json"
docker compose down
docker compose up -d --wait
node verify.cjs
for mode in restore transfer; do
 export COMPOSE_PROJECT_NAME="ax-$mode-$(openssl rand -hex 4)"
 export PORT=$((18000 + RANDOM % 8000))
 export AXONIO_URL="http://127.0.0.1:$PORT"
 export DB_PASSWORD=$(openssl rand -hex 32)
 docker compose up -d --wait db
 if [[ $mode == restore ]]; then
   docker compose exec -T db pg_restore -U axon -d axon --exit-on-error --no-owner < "$dir/axon.dump"
 fi
 docker compose up --build -d --wait
 if [[ $mode == transfer ]]; then
   printf '%s' "$PASSWORD" | docker compose exec -T api node server.cjs bootstrap "$EMAIL"
   id=$(node verify.cjs create)
   docker compose exec -T api node portable.cjs import "$id" < "$dir/workspace.json"
   if docker compose exec -T api node portable.cjs import "$id" < "$dir/workspace.json"; then exit 1; fi
   node verify.cjs "$id"
 else
   node verify.cjs
 fi
 docker compose down
done
echo "Synthetic backup and export saved under $dir"
