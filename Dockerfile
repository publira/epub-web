# Go Route Handlers compile only for the platform `next build` runs on, so
# the builder runs on the target platform (under emulation for a foreign one)
# rather than on $BUILDPLATFORM.
FROM golang:1.27.5-trixie@sha256:0927a69e8e51ee2a7c8a9eebd81faf0dc9b363f3192a7e84f8c9b41635565f3c AS go

# The pnpm that packageManager in package.json names.
FROM ghcr.io/pnpm/pnpm:12.29.0@sha256:c1e1c5314d3d41c540c138073b33094f482ebbff3e8b6f80e3ad62157664377c AS pnpm

FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS builder

ENV NEXT_TELEMETRY_DISABLED=1
ENV PATH="/usr/local/go/bin:${PATH}"

COPY --from=go /usr/local/go /usr/local/go
# The slim image has no CA bundle, which Go needs to download modules.
COPY --from=go /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# Node.js 26 ships without Corepack, so take pnpm from its official image.
COPY --from=pnpm /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# `next build` compiles the Go code offline, from the module cache.
COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN pnpm build

FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9

WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# The standalone output carries the compiled Go executable, so the image
# needs no Go toolchain.
COPY --from=builder --chown=65532:65532 /app/.next/standalone ./
COPY --from=builder --chown=65532:65532 /app/.next/static ./.next/static

# server.js binds HOSTNAME and PORT. Docker sets HOSTNAME to the container ID
# only when the image leaves it unset.
ENV HOSTNAME=0.0.0.0
ENV PORT=8080

EXPOSE 8080

# The image's entry point is node.
CMD ["server.js"]
