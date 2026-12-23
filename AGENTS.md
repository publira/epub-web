# EPUB Web Agent Guide

Repository-specific conventions for coding agents.

## Repository overview

A Next.js application that serves one localized page, versioned upload endpoints under `/api/v1/uploads`, and two EPUB conversion APIs: `POST /api/build` turns images into a fixed-layout EPUB, `POST /api/extract` returns an EPUB's images as a ZIP. EPUB reading and writing lives in [`github.com/publira/epub`](https://github.com/publira/epub); this repository is the web layer around it.

The APIs are Go Route Handlers and locale negotiation is the Go Proxy (`experimental.goRoutes`). A `route.go` only calls a handler in `internal/api`; keep Go code in `internal/*`, each file paired with a `*_test.go`.

Run `pnpm install`, `pnpm check`, and `pnpm fix` from the root, never `npm`. `nodeLinker: hoisted` keeps the `replace` of `nextjs.org/go` in `go.mod` at `./node_modules/next/go`; do not change it.

## Verification

Every `go` command needs `pnpm install` first, since `go.mod` resolves `nextjs.org/go` from `node_modules`, and `next build` and `next dev` need `go mod download`, since they compile Go offline.

After a TypeScript change, run `pnpm check`, `pnpm typecheck`, and `pnpm test`; after a Go change, `go build ./...`, `golangci-lint run`, and `go test ./...`. A change that crosses the Node.js and Go processes, such as headers, status codes, cancellation, or shutdown, also needs `pnpm build` and `pnpm test:integration`. A change to an editor workflow, its layout, or its touch input also needs `pnpm build` and `pnpm test:e2e`. A build must leave `go.mod` unchanged.

`pnpm install` installs a [lefthook](https://lefthook.dev/) `commit-msg` hook. It checks the message with commitlint and [`@publira/commitlint-config`](https://github.com/publira/commitlint-config/tree/main/packages/commitlint-config#readme), whose README lists the rules. When it rejects a message, correct it and commit again.

## Language

Everything in the repository is **English** apart from the translated UI copy and the test data that exercises non-ASCII text: `README.md`, `CONTRIBUTING.md`, code comments, test labels (`describe` / `it`, `t.Run`), commit messages, Issues, and pull requests. The UI catalogs are `locales/*.json`: `en.json` defines the message keys, every file carries the same nested keys, and a new language also needs an entry in `locales/index.ts`. The server discovers the catalog files through a Turbopack glob. `EPUB_WEB_SUPPORTED_LANGUAGES` selects EPUB metadata languages, not the interface language.

Answer the user in the language of their own prose — quoted logs or UI strings do not decide it — and in English when no user prose settles it, such as a scheduled or CI-started run.

## Backend conventions

### Configuration

`internal/config` reads the environment through getters, never `os.Getenv` at the call site. Every knob is `EPUB_WEB_*`, apart from the `HOSTNAME` and `PORT` the Next.js server binds; a getter falls back to its `Default*` constant on a missing or malformed value, and `0` means unlimited. The page reads the knobs it validates against again in `lib/config.ts`, which parses them exactly as Go does; `internal/config/testdata/cases.json` holds the cases both are tested against. A new knob needs the Go getter, the `lib/config.ts` getter and `AppConfig` field when the client validates against it, the cases, and the README table row. Do not add a shared configuration file, code generation, or build-time values.

### Fixed upload limits

- The 32 upload slots in `internal/api/uploads.go` cap concurrent upload management and download-link requests per process. The 30-second context deadline on management requests bounds storage work and how long these requests can occupy a slot, even when the configurable request timeout is longer or disabled.
- `upload.ConversionTimeout` caps object-backed conversions at two minutes. The project lease lasts ten seconds longer so an interrupted conversion has time to release it before another request can acquire it. A shorter configured request timeout still takes precedence.
- The fixed ledger allowances bound the storage, object count, and request work each session can consume. Batch, asset, project, and output limits also bound the size of a manifest containing a draft, extracted image records, and discarded entries. Change those limits together with the manifest capacity test in `internal/upload/ledger_test.go`. Request and retry allowances bound repetitive storage calls, with a separate allowance for cleanup so a session can still discard its data after exhausting its regular requests.

### Input encryption

With `EPUB_WEB_STORAGE_ENCRYPTION_KEY`, the browser encrypts Build inputs. `internal/upload/encryption.go` and `lib/input-encryption.ts` implement the same envelope and share the known answer in `internal/upload/testdata/envelope.json`. Change the format only under a new version, and keep reading the former one for the retention period.

- The ledger records the format and the master key ID in the project's `Mode`, since a replica that predates a format keeps the mode but drops fields it does not know. Compare modes through `purpose()`.
- `asset.Size` is the size of the stored object. Apply file limits to the size without `overhead()`, and storage allowances to the stored size.
- Fail closed: a missing key, an unknown format, or a failed authentication is an error, never a plaintext upload or read. Keep keys out of logs, URLs, manifests, and drafts.

### Routing and middleware

Use a major version in new public API paths (`/api/v{major}/...`). Use `v1` for the first version. Keep backward-compatible changes in the same major version and increment the version for breaking changes.

Use the middleware for the request transport.

- Multipart build and extract use `withLog(withFetchSiteCheck(withConversionLimit(...)))`. The multipart branch runs `withTimeout(withLimit(...))` to cap and parse the multipart body and remove temporary files. The JSON branch uses `withObjectConversionLimit` for the Origin check, conversion slots, and context deadline, and limits the body in its JSON decoder.
- JSON upload and draft management use `uploadHandler` in `internal/api/uploads.go`, which wraps the handler in `withLog(withFetchSiteCheck(withTimeout(...)))` and adds the Origin check, upload slots, and the management deadline. Each decoder applies its own `http.MaxBytesReader` limit, including limits on both compressed and decompressed draft saves.
- `POST /api/v1/uploads/download` (`ExtractSelection`) uses the object conversion middleware and the bounded JSON decoder. The middleware applies the shorter of the fixed conversion ceiling and the configured request timeout when configured.
- `GET /api/v1/uploads/download` (`ExtractDownload`) uses logging and the configured timeout, with the Origin check and upload slots in the handler. The handler rejects `cross-site` and `same-site` Fetch Metadata values because the outer fetch-site middleware checks only write methods. This GET reads query parameters and redirects to a signed URL.

The matcher in `proxy.go` leaves out the API, so uploads never pass through the proxy. The public URLs keep the language and the mode in `?lang=` and `?mode=`. The proxy rewrites them to the prerendered `app/[locale]` pages, which read the language with `next/root-params`, and redirects a request for an internal path to its public URL.

### Errors and logging

API errors go through `newBadRequestError` / `newRequestTimeoutError` and `writeJSONError`, so clients always get `{"code", "message"}`. Do not call `http.Error` on an API route. Logging is `log/slog` with key-value attributes.

Classify what `publira/epub` reports through `internal/finding`. It matches the library's error types, and its tests take each finding from the library. Do not match message text anywhere.

### Image work

`EPUB_WEB_WORKERS` bounds parallel image validation, and each build transforms one input at a time. Build, extract, inspection, and selected-image ZIPs share the process-wide `EPUB_WEB_MAX_CONVERSIONS` limit. Acquire a slot after reading the request body and hold it through conversion and scratch cleanup. `EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES` caps each conversion spool. The multipart body and storage ledger retain their own limits.

## Frontend conventions

### React

Cache Components is on: each language and mode is prerendered with its layout and forms. The limits from the environment reach the client as a promise: only what shows them waits inside `<Suspense>` with a skeleton, and event handlers await it, so keep request-time reads out of the shell. Switching the language or the mode is a `<Link replace>` navigation, and the forms keep their state in `components/editor/editor-state.tsx`, since Next.js mounts them again under another `[locale]` or shows a page it kept hidden.

A saved draft outlives a deploy, and one that fails the editor schema in `lib/editor-draft-values.ts` can only be discarded. Give a new field `.default()` or `.catch()`, or bump the document version with a migration, and leave the version 1 fixture in `components/editor/draft-recovery.test.tsx` as it is.

The React Compiler is enabled, so do not hand-write `useMemo`, `useCallback`, or `memo` for performance.

### Localization

UI copy uses `@publira/intl` and Unicode MessageFormat 2. Server Components call `getMessages` from `#lib/server-i18n`, which resolves the `[locale]` root param through `getPageLocale`. Pass a locale explicitly when formatting metadata for another language. Client Components call `useClientMessages` or `useClientLocale` from `#components/i18n/client-messages`. Add client messages to the selection in `locales/client.ts` and keep full catalog loaders server-only. Use `formatRichMessage` with app-owned React renderers for markup such as links. The unit suite validates MF2 syntax, keys, and variables against the English catalog with `validateCatalogs`.

A message kept in state is a `LocalizedText` formatter so it re-renders in the new language after a switch. Set it through an updater (`setError(() => message)`), since React would call a bare function. A component test renders under `TestIntlProvider` and asserts the English copy unless switching language is what it tests.

### Imports and tests

Import shared modules through `#lib/*`, `#components/*`, and `#locales`; relative imports stay for siblings and for a test importing its own subject. Vitest runs with `globals: false`, and a test opts into a DOM with a `// @vitest-environment jsdom` comment. Playwright runs `e2e/`, which emulates phones, apart from `desktop.test.ts`. Lint suppressions carry a reason (`// oxlint-disable-next-line rule -- why`).

## CI and release

Release Please manages release pull requests, tags, and GitHub Releases from Conventional Commits on `main`. `release.yml` pushes `ghcr.io/publira/epub-web` when called by the Release Please workflow or when a GitHub Release is published manually. Next.js cannot cross-compile Go, so each architecture builds on a runner of its own. Actions are pinned to a commit SHA with the version in a trailing comment, and base images are digest-pinned behind a readable tag. Keep both forms so Renovate can keep updating them.

## Skill packages

Entries in `.agents/skills/*` listed in `skills-lock.json` are vendored: `npx skills` overwrites them, and the maintenance bot in `publira/agents` runs `npx skills update -p -y` weekly and opens a pull request when there is a diff. Do not edit them; a patch is lost at the next update. Reading them for reference is fine. When this repository's policy and a skill disagree, this file wins. `.claude/skills/*` reaches the same skills through relative symlinks.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
