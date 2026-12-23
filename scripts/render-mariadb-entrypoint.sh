#!/bin/bash
# Render free web service assigns $PORT (default 10000). MariaDB must listen there
# so Render's internal routing can reach it. Data lives on the container filesystem
# (free plan has no persistent disks) — see RENDER-PRODUCTION-DEPLOYMENT.md risks.
if [ -n "${PORT:-}" ]; then
  set -- "$@" --port="$PORT"
fi
exec docker-entrypoint.sh "$@"
