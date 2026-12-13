# Contributing

## Tech stack

- [Next.js](https://nextjs.org/) App Router with Turbopack, serving the page from React Server Components
- Go for the API, as [Go Route Handlers](https://nextjs.org/docs/app/api-reference/file-conventions/route-go), and for locale negotiation, as a [Go Proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy-go)
- React, TypeScript, Tailwind CSS, next-intl, TanStack Query and TanStack Form

## Setup

### Dev Container

Reopen the repository in the Dev Container to install dependencies and start a local RustFS service automatically. The startup hook creates the development bucket, configures CORS for port 3000, and generates a session key in `.env.development.local`. The Dev Container forwards port 9615 for browser uploads.

Run `pnpm dev` and open `http://localhost:3000` to try direct uploads in Build and Extract. Run `pnpm build` followed by `pnpm test:integration` to exercise both multipart and direct uploads. CI uses the same RustFS setup. If RustFS failed to start, rerun `.devcontainer/post-start.sh` from the repository root.

### Prerequisites

- Go, at the version in the `go` directive of `go.mod`
- Node.js, at the version in `devEngines` of `package.json`
- pnpm, at the version in `packageManager` of `package.json`

### 1. Install dependencies

Install with pnpm first: `go.mod` resolves the Next.js Go SDK, `nextjs.org/go`, from `node_modules/next/go`.

```bash
pnpm install
go mod download
```

### 2. Start the development server

```bash
pnpm dev
```

One server at `http://localhost:3000` serves the page and the API, and recompiles the Go code when it changes.

To run the production build as the image does:

```bash
pnpm build
pnpm start
```

## Tests and checks

```bash
pnpm check
pnpm typecheck
pnpm test
```

```bash
go build ./...
golangci-lint run
go test ./...
```

The integration tests start the production build, `.next/standalone/server.js` with its Go executable, and exercise the page, the API, and the shutdown across the Node.js and Go processes:

```bash
pnpm build
pnpm test:integration
```

## Go modules and `go.mod`

`go.mod` maps `nextjs.org/go` to `./node_modules/next/go`, which `next build` and `next dev` keep up to date; `nodeLinker: hoisted` keeps that path stable. After changing a Go dependency, run:

```bash
pnpm install
go mod tidy
```
