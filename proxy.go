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

// These names are shared with lib/i18n.ts.
const (
	localeQueryParam = "lang"
	localeCookieName = "epub-web-locale"
)

// localeCookieMaxAge keeps an explicit choice for a year, as lib/i18n.ts does
// when the visitor picks a language in the page.
const localeCookieMaxAge = 365 * 24 * 60 * 60

// Config skips the Route Handlers, the health checks, and the static assets,
// none of which depend on the interface language.
var Config = proxy.Config{
	Matcher: []proxy.Matcher{
		{Source: "/((?!api/|_next/|livez$|readyz$|.*\\..*).*)"},
	},
}

// Proxy serves every page from app/[locale] in the negotiated language,
// keeping the URL: / renders /ja, and /about would render /ja/about. It
// remembers a ?lang= choice in a cookie. A path that already starts with an
// interface language goes on unchanged, which also covers the rewritten path
// Next.js calls Proxy with again.
func Proxy(w http.ResponseWriter, r *http.Request) {
	first, _, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if slices.Contains(interfaceLanguages, first) {
		proxy.Next(w)

		return
	}

	lang, source := resolveLocale(r)
	if source == sourceQuery {
		http.SetCookie(w, &http.Cookie{
			Name:     localeCookieName,
			Value:    lang,
			Path:     "/",
			MaxAge:   localeCookieMaxAge,
			SameSite: http.SameSiteLaxMode,
		})
	}

	destination := "/" + lang
	if r.URL.Path != "/" {
		destination += r.URL.Path
	}
	proxy.Rewrite(w, (&url.URL{Path: destination, RawQuery: r.URL.RawQuery}).String())
}
