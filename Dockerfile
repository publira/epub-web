# The pnpm that packageManager in package.json names.
FROM --platform=$BUILDPLATFORM ghcr.io/pnpm/pnpm:12.28.0-alpine@sha256:ceebfda2c66b380934ae83c2be6a20a9e04df1cace9da4005178d65f60ddb36e AS pnpm

FROM --platform=$BUILDPLATFORM node:26.14.0-alpine3.23@sha256:b8c56f4bf34a261b6f580d6b0bc56cee3bd0271208a8457935d47d5778b411cc AS frontend-builder

# Node.js 26 ships without Corepack, so take pnpm from its official image.
COPY --from=pnpm /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json ./frontend/
COPY locales/package.json ./locales/
RUN pnpm install --frozen-lockfile --filter @publira/epub-web

COPY locales/ ./locales/
COPY frontend/ ./frontend/
RUN pnpm --filter @publira/epub-web run build

FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine3.23@sha256:f70850ef6ce341e8b6427f677049145d63c0b7ce002d4d7e3d464828b1b96dcd AS go-builder

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .

COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -o epub-web .

FROM gcr.io/distroless/static-debian12:latest@sha256:d75cdd72874d4790092fcb1b058493ecf6bb5bf2b2b897045b00ff01d91843f2

WORKDIR /

COPY --from=go-builder /app/epub-web /epub-web

EXPOSE 8080

ENTRYPOINT ["/epub-web"]
