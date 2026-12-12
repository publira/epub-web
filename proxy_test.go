package proxy

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// forwardedHeader reads a request header that Proxy passes downstream through
// the Next.js override headers, which the SDK keys in lower case rather than
// in the canonical form Header.Get looks up.
func forwardedHeader(rec *httptest.ResponseRecorder, name string) string {
	values := rec.Header()["x-middleware-request-"+strings.ToLower(name)]
	if len(values) == 0 {
		return ""
	}

	return values[0]
}

func TestProxy_ForwardsTheNegotiatedLocale(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/?mode=extract", nil)
	req.Header.Set("Accept-Language", "ja-JP,ja;q=0.9")
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := rec.Header().Get("x-middleware-next"); got != "1" {
		t.Fatalf("expected the request to continue, got x-middleware-next %q", got)
	}
	if got := forwardedHeader(rec, localeHeader); got != "ja" {
		t.Fatalf("expected locale ja, got %q", got)
	}
	if got := forwardedHeader(rec, localeSourceHeader); got != string(sourceHeader) {
		t.Fatalf("expected source %q, got %q", sourceHeader, got)
	}
	if got := forwardedHeader(rec, "Host"); got != req.Host {
		t.Fatalf("expected the host %q to be kept, got %q", req.Host, got)
	}
	if got := rec.Header().Get("Set-Cookie"); got != "" {
		t.Fatalf("expected no cookie without ?lang=, got %q", got)
	}
}

func TestProxy_ReplacesClientLocaleHeaders(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set(localeHeader, "ja")
	req.Header.Set(localeSourceHeader, string(sourceQuery))
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := forwardedHeader(rec, localeHeader); got != fallbackLanguage {
		t.Fatalf("expected the client's locale header to be replaced, got %q", got)
	}
	if got := forwardedHeader(rec, localeSourceHeader); got != string(sourceFallback) {
		t.Fatalf("expected the client's source header to be replaced, got %q", got)
	}
}

func TestProxy_RemembersTheQueryLanguage(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/?lang=ja", nil)
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("expected one cookie, got %v", cookies)
	}
	cookie := cookies[0]
	if cookie.Name != localeCookieName || cookie.Value != "ja" || cookie.Path != "/" ||
		cookie.MaxAge != localeCookieMaxAge || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected cookie %+v", cookie)
	}
	if got := forwardedHeader(rec, localeSourceHeader); got != string(sourceQuery) {
		t.Fatalf("expected source %q, got %q", sourceQuery, got)
	}
}
