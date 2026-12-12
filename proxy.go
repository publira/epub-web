// Package proxy is the Next.js Go Proxy. It negotiates the interface language
// of each page request before the page renders.
package proxy

import (
	"net/http"

	"nextjs.org/go/proxy"
)

// These names are shared with lib/locale.ts and lib/i18n.ts.
const (
	localeQueryParam   = "lang"
	localeCookieName   = "epub-web-locale"
	localeHeader       = "X-Epub-Web-Locale"
	localeSourceHeader = "X-Epub-Web-Locale-Source"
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

// Proxy passes the negotiated language to the page in request headers,
// replacing any the client sent, and remembers a ?lang= choice in a cookie.
func Proxy(w http.ResponseWriter, r *http.Request) {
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

	headers := r.Header.Clone()
	headers.Set("Host", r.Host)
	headers.Set(localeHeader, lang)
	headers.Set(localeSourceHeader, string(source))
	proxy.Next(w, proxy.WithRequestHeaders(headers))
}
