# Contributing

## Tech stack

- [Next.js](https://nextjs.org/) App Router with Turbopack, serving the page from React Server Components
- Go for the API, as [Go Route Handlers](https://nextjs.org/docs/app/api-reference/file-conventions/route-go), and for locale negotiation, as a [Go Proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy-go)
- React, TypeScript, Tailwind CSS, `@publira/intl`, TanStack Query and TanStack Form

## Setup

### Dev Container

Open or rebuild the Dev Container to start the workspace and RustFS services defined in `.devcontainer/compose.yaml` and install dependencies. The startup hook creates the development bucket, configures CORS for port 3000, and generates a session key and an image encryption key in `.env.development.local`. The workspace shares the RustFS service’s network namespace so the Dev Container can forward port 9615 for browser uploads.

Run `pnpm dev` and open `http://localhost:3000` to try direct uploads in Build and Extract. Run `pnpm build` followed by `pnpm test:integration` to exercise both multipart and direct uploads. CI starts the RustFS service from the same Compose file. If bucket setup fails, rerun `.devcontainer/configure-rustfs.sh` from the repository root after confirming the RustFS service is running.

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

Some Go tests validate generated EPUBs with [EPUBCheck](https://github.com/w3c/epubcheck). They need an `epubcheck` command on `PATH`, and skip that validation without one. CI installs the version pinned in `.github/workflows/ci.yml` and fails when the command is missing.

The integration tests start the production build, `.next/standalone/server.js` with its Go executable, and exercise the page, the API, and the shutdown across the Node.js and Go processes:

```bash
pnpm build
pnpm test:integration
```

The browser tests run the editor workflows against the production build in Chromium and WebKit, with the viewport and touch support of a phone in both orientations. `e2e/desktop.test.ts` covers the page list in a desktop window of Chromium, with a mouse and a keyboard. Install the browsers once, then run them:

```bash
pnpm exec playwright install --with-deps chromium webkit
pnpm build
pnpm test:e2e
```

The phone tests emulate a device, so confirm the following on a physical one, iOS Safari above all: touch scrolling and reordering in WebKit, the file picker, the on-screen keyboard and the zoom on a focused field, native selects, and where a download is saved. A test marked with `test.fail` reproduces a known defect and names its issue. Remove the mark together with the defect.

## Commit messages

`pnpm install` installs a [lefthook](https://lefthook.dev/) `commit-msg` hook that checks each commit message with commitlint. The rules, including how to disclose a coding agent, are in [`@publira/commitlint-config`](https://github.com/publira/commitlint-config/tree/main/packages/commitlint-config#readme). When the hook rejects a message, correct it and commit again.

## Go modules and `go.mod`

`go.mod` maps `nextjs.org/go` to `./node_modules/next/go`, which `next build` and `next dev` keep up to date; `nodeLinker: hoisted` keeps that path stable. After changing a Go dependency, run:

```bash
pnpm install
go mod tidy
```

## Releases

Release Please opens or updates a release pull request from Conventional Commits on `main`. The pull request updates `package.json`, `.release-please-manifest.json`, and `CHANGELOG.md`. A maintainer may need to approve the CI runs for the pull request created by GitHub Actions. After the pull request merges, Release Please publishes the `vX.Y.Z` tag and GitHub release.

Use `fix(deps):` for dependency updates that affect the published image. They appear under **Dependencies** and can open a patch release pull request on their own, so users can get the updated dependencies in a published image. Use `chore(deps):` for development-only updates. Release Please omits these entries from the changelog and does not open a release pull request for them alone.

Use `perf:` for changes whose primary purpose is to improve performance. Release Please lists them under **Performance Improvements**.

The Release Please workflow then builds and publishes the matching `ghcr.io/publira/epub-web` image for amd64 and arm64. Match a release to its image with the tag `X.Y.Z`. The latest GitHub release also updates `latest`.

If a published release is missing its image, run the **Release** workflow manually with that release tag. For example, run `gh workflow run release.yml -f tag_name=v2.1.0`. Manual and automatic publications share a queue and check the latest GitHub release before pushing their manifests.
