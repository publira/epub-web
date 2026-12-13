#!/usr/bin/env bash

set -euo pipefail

devcontainer_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

# Provision only the disposable fixture, even if the developer's shell has
# credentials or endpoint overrides for a different S3 deployment.
set -a
# shellcheck source=.devcontainer/rustfs.env
source "${devcontainer_dir}/rustfs.env"
set +a

compose=(docker compose --env-file "${devcontainer_dir}/rustfs.env" -f "${devcontainer_dir}/compose.rustfs.yml")
"${compose[@]}" up -d
if ! curl --fail --silent --show-error --output /dev/null --connect-timeout 2 \
  --retry 12 --retry-all-errors --retry-max-time 60 --max-time 5 "${EPUB_WEB_S3_ENDPOINT}/health"; then
  "${compose[@]}" logs rustfs >&2
  exit 1
fi

export AWS_ACCESS_KEY_ID="${EPUB_WEB_S3_ACCESS_KEY_ID}" AWS_SECRET_ACCESS_KEY="${EPUB_WEB_S3_SECRET_ACCESS_KEY}"
export AWS_SESSION_TOKEN=
s3=(aws --no-cli-pager --region "${EPUB_WEB_S3_REGION}" --endpoint-url "${EPUB_WEB_S3_ENDPOINT}" s3api)
if ! "${s3[@]}" head-bucket --bucket "${EPUB_WEB_S3_BUCKET}" >/dev/null 2>&1; then
  "${s3[@]}" create-bucket --bucket "${EPUB_WEB_S3_BUCKET}" >/dev/null
fi

"${s3[@]}" put-bucket-cors --bucket "${EPUB_WEB_S3_BUCKET}" --cors-configuration '{
  "CORSRules": [{
    "AllowedOrigins": ["http://localhost:3000", "http://127.0.0.1:3000"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["Content-Type", "Cache-Control", "If-None-Match"],
    "ExposeHeaders": ["ETag"]
  }]
}'
"${s3[@]}" put-bucket-lifecycle-configuration --bucket "${EPUB_WEB_S3_BUCKET}" --lifecycle-configuration '{
  "Rules": [{
    "ID": "expire-temporary-uploads",
    "Status": "Enabled",
    "Filter": {"Prefix": "epub-web/tmp/"},
    "Expiration": {"Days": 1},
    "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 1}
  }]
}'
