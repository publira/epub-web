# EPUB Web Agent Guide

Repository-specific conventions for coding agents.

## Repository overview

A Next.js application that serves one localized page, versioned upload endpoints under `/api/v1/uploads`, and two EPUB conversion APIs: `POST /api/build` turns images into a fixed-layout EPUB, `POST /api/extract` returns an EPUB's images as a ZIP. EPUB reading and writing lives in [`github.com/publira/epub`](https://github.com/publira/epub); this repository is the web layer around it.

The APIs are Go Route Handlers and locale negotiation is the Go Proxy (`experimental.goRoutes`). A `route.go` only calls a handler in `internal/api`; keep Go code in `internal/*`, each file paired with a `*_test.go`.

Run `pnpm install`, `pnpm check`, and `pnpm fix` from the root, never `npm`. `nodeLinker: hoisted` keeps the `replace` of `nextjs.org/go` in `go.mod` at `./node_modules/next/go`; do not change it.

## Verification

Every `go` command needs `pnpm install` first, since `go.mod` resolves `nextjs.org/go` from `node_modules`, and `next build` and `next dev` need `go mod download`, since they compile Go offline.

After a TypeScript change, run `pnpm check`, `pnpm typecheck`, and `pnpm test`; after a Go change, `go build ./...`, `golangci-lint run`, and `go test ./...`. A change that crosses the Node.js and Go processes, such as headers, status codes, cancellation, or shutdown, also needs `pnpm build` and `pnpm test:integration`. A build must leave `go.mod` unchanged.

## Language

Everything in the repository is **English** apart from the translated UI copy and the test data that exercises non-ASCII text: `README.md`, `CONTRIBUTING.md`, code comments, test labels (`describe` / `it`, `t.Run`), commit messages, Issues, and pull requests. The UI catalogs are `locales/*.json`: `en.json` defines the message keys, every file carries the same nested keys, and a new language also needs its entry in `locales/index.ts`. `EPUB_WEB_SUPPORTED_LANGUAGES` selects EPUB metadata languages, not the interface language.

Answer the user in the language of their own prose — quoted logs or UI strings do not decide it — and in English when no user prose settles it, such as a scheduled or CI-started run.

## Backend conventions

### Configuration

`internal/config` reads the environment through getters, never `os.Getenv` at the call site. Every knob is `EPUB_WEB_*`, apart from the `HOSTNAME` and `PORT` the Next.js server binds; a getter falls back to its `Default*` constant on a missing or malformed value, and `0` means unlimited. The page reads the knobs it validates against again in `lib/config.ts`, which parses them exactly as Go does; `internal/config/testdata/cases.json` holds the cases both are tested against. A new knob needs the Go getter, the `lib/config.ts` getter and `AppConfig` field when the client validates against it, the cases, and the README table row. Do not add a shared configuration file, code generation, or build-time values.

### Routing and middleware

Use a major version in new public API paths (`/api/v{major}/...`). Use `v1` for the first version. Keep backward-compatible changes in the same major version and increment the version for breaking changes.

Upload handlers in `internal/api/handler.go` get `withLog(withFetchSiteCheck(withTimeout(withLimit(...))))`; give a new upload endpoint the same chain. The matcher in `proxy.go` leaves out the API, so uploads never pass through the proxy; keep it that way. The public URLs keep the language and the mode in `?lang=` and `?mode=`; the proxy rewrites them to the prerendered `app/[locale]` pages, which read the language with `next/root-params`, and redirects a request for an internal path to its public URL.

### Errors and logging

API errors go through `newBadRequestError` / `newRequestTimeoutError` and `writeJSONError`, so clients always get `{"code", "message"}`. Do not call `http.Error` on an API route. Logging is `log/slog` with key-value attributes.

### Image work

Image work is bounded by `EPUB_WEB_WORKERS` and checked against the limits before decoding, because the service targets a small memory allocation. Do not make it unboundedly parallel.

## Frontend conventions

### React

Cache Components is on: each language and mode is prerendered with its layout and forms. The limits from the environment reach the client as a promise: only what shows them waits inside `<Suspense>` with a skeleton, and event handlers await it, so keep request-time reads out of the shell. Switching the language or the mode is a `<Link replace>` navigation, and the forms keep their state in `components/editor/editor-state.tsx`, since Next.js mounts them again under another `[locale]` or shows a page it kept hidden.

The React Compiler is enabled, so do not hand-write `useMemo`, `useCallback`, or `memo` for performance.

### Localization

UI copy goes through next-intl, never as a literal in a component: `getTranslations` from `next-intl/server` in Server Components, `useTranslations` in Client Components. `i18n/request.ts` loads the catalog of the `[locale]` root param, and `NextIntlClientProvider` passes only that catalog to the client. A message kept in state is a `LocalizedText` formatter rather than a string, so it re-renders in the new language after a switch; set it through an updater (`setError(() => message)`), since React would call a bare function. A component test renders under `TestIntlProvider` and asserts the English copy unless switching language is what it tests.

### Imports and tests

Import shared modules through `#lib/*`, `#components/*`, and `#locales`; relative imports stay for siblings and for a test importing its own subject. Vitest runs with `globals: false`, and a test opts into a DOM with a `// @vitest-environment jsdom` comment. Lint suppressions carry a reason (`// oxlint-disable-next-line rule -- why`).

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
