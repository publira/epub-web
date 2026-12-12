package proxy

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProxy_RewritesToTheNegotiatedLocale(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/?mode=extract", nil)
	req.Header.Set("Accept-Language", "ja-JP,ja;q=0.9")
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := rec.Header().Get("x-middleware-rewrite"); got != "/ja?mode=extract" {
		t.Fatalf("expected a rewrite to /ja?mode=extract, got %q", got)
	}
	if got := rec.Header().Get("Set-Cookie"); got != "" {
		t.Fatalf("expected no cookie without ?lang=, got %q", got)
	}
}

func TestProxy_RemembersTheQueryLanguage(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/?lang=ja", nil)
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := rec.Header().Get("x-middleware-rewrite"); got != "/ja?lang=ja" {
		t.Fatalf("expected a rewrite to /ja?lang=ja, got %q", got)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("expected one cookie, got %v", cookies)
	}
	cookie := cookies[0]
	if cookie.Name != localeCookieName || cookie.Value != "ja" || cookie.Path != "/" ||
		cookie.MaxAge != localeCookieMaxAge || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected cookie %+v", cookie)
	}
}

func TestProxy_RewritesEveryPage(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/about?lang=ja", nil)
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := rec.Header().Get("x-middleware-rewrite"); got != "/ja/about?lang=ja" {
		t.Fatalf("expected a rewrite to /ja/about?lang=ja, got %q", got)
	}
}

func TestProxy_PassesLocalizedPathsThrough(t *testing.T) {
	// Next.js calls Proxy again with the path it rewrote to.
	for _, path := range []string{"/ja", "/en/about"} {
		t.Run(path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			rec := httptest.NewRecorder()

			Proxy(rec, req)

			if got := rec.Header().Get("x-middleware-next"); got != "1" {
				t.Fatalf("expected the request to continue, got x-middleware-next %q", got)
			}
			if got := rec.Header().Get("x-middleware-rewrite"); got != "" {
				t.Fatalf("expected no rewrite, got %q", got)
			}
		})
	}
}
