#!/usr/bin/env bash

set -euo pipefail

.devcontainer/configure-rustfs.sh

# Next.js reads this only for development. Keep any existing settings.
if [[ -z ${EPUB_WEB_UPLOAD_SESSION_SECRET:-} ]] &&
	! rg -q '^[[:space:]]*(export[[:space:]]+)?EPUB_WEB_UPLOAD_SESSION_SECRET[[:space:]]*=' .env.development.local 2>/dev/null; then
	secret=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')
	(umask 077; printf '\nEPUB_WEB_UPLOAD_SESSION_SECRET=%s\n' "${secret}" >> .env.development.local)
fi

# The inner Docker daemon's storage outlives Dev Container rebuilds. A slow
# daemon must not fail the container start.
readonly timeout=30

for _ in $(seq "${timeout}"); do
	if docker info >/dev/null 2>&1; then
		docker image prune --all --force --filter "until=168h" || true
		exit 0
	fi
	sleep 1
done

echo "dockerd did not become ready within ${timeout}s; skipping the image prune." >&2
