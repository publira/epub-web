#!/usr/bin/env bash

set -euo pipefail

# GOTMPDIR is on disk, so the work directories of killed Go runs outlive a
# restart. VS Code waits for this hook, so no Go command is running yet.
mkdir -p "${GOTMPDIR}"
find "${GOTMPDIR}" -mindepth 1 -maxdepth 1 -name 'go-build*' -exec rm -rf -- {} +

.devcontainer/configure-rustfs.sh

# Next.js reads this only for development. Keep any existing settings.
for name in EPUB_WEB_UPLOAD_SESSION_SECRET EPUB_WEB_STORAGE_ENCRYPTION_KEY; do
	if [[ -z ${!name:-} ]] &&
		! rg -q "^[[:space:]]*(export[[:space:]]+)?${name}[[:space:]]*=" .env.development.local 2>/dev/null; then
		secret=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')
		(umask 077; printf '\n%s=%s\n' "${name}" "${secret}" >> .env.development.local)
	fi
done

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
