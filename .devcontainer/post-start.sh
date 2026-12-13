#!/usr/bin/env bash

# Docker Engine never prunes images on its own, and the inner daemon's storage
# outlives Dev Container rebuilds. No `set -e`: a slow or absent dockerd must
# not fail the container start.

set -uo pipefail

readonly timeout=30

for _ in $(seq "${timeout}"); do
	if docker info >/dev/null 2>&1; then
		if .devcontainer/start-rustfs.sh; then
			# Next.js reads this only for development. Keep any existing settings.
			if [[ -z ${EPUB_WEB_UPLOAD_SESSION_SECRET:-} ]] &&
				! rg -q '^[[:space:]]*(export[[:space:]]+)?EPUB_WEB_UPLOAD_SESSION_SECRET[[:space:]]*=' .env.development.local 2>/dev/null; then
				if secret=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'); then
					(umask 077; printf '\nEPUB_WEB_UPLOAD_SESSION_SECRET=%s\n' "${secret}" >> .env.development.local)
				fi
			fi
		else
			echo "RustFS setup failed. Rerun .devcontainer/post-start.sh to retry." >&2
		fi
		docker image prune --all --force --filter "until=168h" || true
		exit 0
	fi
	sleep 1
done

echo "dockerd did not become ready within ${timeout}s; skipping RustFS and the image prune." >&2
