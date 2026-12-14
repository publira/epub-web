#!/usr/bin/env bash

set -euo pipefail

sudo chown -R vscode:vscode \
  /home/vscode/.claude \
  /home/vscode/.codex \
  /home/vscode/.config \
  /home/vscode/.gemini \
  /home/vscode/.grok

# Go refuses a GOTMPDIR that does not exist.
mkdir -p "${GOTMPDIR}"

# go.mod resolves nextjs.org/go from node_modules/next/go, so install first.
pnpm install --frozen-lockfile
go mod download
