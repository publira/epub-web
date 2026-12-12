// Package proxy is the Next.js Go Proxy. It negotiates the interface language
// of each page request and routes it to the page prerendered in that language.
package proxy

import (
	"net/http"
	"net/url"
	"slices"
	"strings"

	"nextjs.org/go/proxy"
)

// These names are shared with lib/i18n.ts and lib/mode.ts.
const (
	localeQueryParam = "lang"
	localeCookieName = "epub-web-locale"
	modeQueryParam   = "mode"
	extractMode      = "extract"
)

// rewrittenHeader marks a request Proxy has rewritten. Next.js can call Proxy
// again with the rewritten path (vercel/next.js#102491), which must go on.
const rewrittenHeader = "X-Epub-Web-Rewritten"

// localeCookieMaxAge keeps an explicit choice for a year.
const localeCookieMaxAge = 365 * 24 * 60 * 60

// Config skips the Route Handlers, the health checks, and the static assets,
// none of which depend on the interface language.
var Config = proxy.Config{
	Matcher: []proxy.Matcher{
		{Source: "/((?!api/|_next/|livez$|readyz$|.*\\..*).*)"},
	},
}

// Proxy serves each public URL from app/[locale] in the negotiated language,
// keeping the URL: /?mode=extract renders /ja/extract, and /about would render
// /ja/about. It remembers the ?lang= of a page load in a cookie, and redirects
// a request for an internal path, such as /ja/extract, to its public URL.
func Proxy(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get(rewrittenHeader) != "" {
		proxy.Next(w)

		return
	}

	if public, ok := publicURL(r.URL); ok {
		http.Redirect(w, r, public, http.StatusPermanentRedirect)

		return
	}

	lang, source := resolveLocale(r)
	if source == sourceQuery && isPageLoad(r) {
		http.SetCookie(w, &http.Cookie{
			Name:     localeCookieName,
			Value:    lang,
			Path:     "/",
			MaxAge:   localeCookieMaxAge,
			SameSite: http.SameSiteLaxMode,
		})
	}

	headers := r.Header.Clone()
	headers.Set("Host", r.Host)
	headers.Set(rewrittenHeader, "1")
	destination := url.URL{Path: internalPath(lang, r.URL), RawQuery: r.URL.RawQuery}
	proxy.Rewrite(w, destination.String(), proxy.WithRequestHeaders(headers))
}

// isPageLoad reports whether the browser loads r as a document, rather than
// fetching it for the client router, as a prefetch of a link in the language
// menu does; the menu remembers a selection itself. Next.js strips the router's
// own headers, such as RSC, before Proxy runs.
func isPageLoad(r *http.Request) bool {
	dest := r.Header.Get("Sec-Fetch-Dest")

	return dest == "" || dest == "document"
}

// internalPath is the app/[locale] path that renders a public URL in lang.
func internalPath(lang string, u *url.URL) string {
	if u.Path != "/" {
		return "/" + lang + u.Path
	}
	if u.Query().Get(modeQueryParam) == extractMode {
		return "/" + lang + "/" + extractMode
	}

	return "/" + lang
}

// publicURL maps an internal path back to the public URL that renders it,
// reporting false for a path that is already public.
func publicURL(u *url.URL) (string, bool) {
	rest := u.Path
	query := u.Query()
	first, after, _ := strings.Cut(strings.TrimPrefix(rest, "/"), "/")
	isInternal := false
	if slices.Contains(interfaceLanguages, first) {
		query.Set(localeQueryParam, first)
		rest = "/" + after
		isInternal = true
	}
	if rest == "/"+extractMode {
		query.Set(modeQueryParam, extractMode)
		rest = "/"
		isInternal = true
	}
	if !isInternal {
		return "", false
	}

	return (&url.URL{Path: rest, RawQuery: query.Encode()}).String(), true
}
