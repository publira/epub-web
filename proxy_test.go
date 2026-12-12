package proxy

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProxy_RewritesToTheNegotiatedLocale(t *testing.T) {
	tests := []struct {
		target string
		want   string
	}{
		{"/", "/ja"},
		{"/?mode=extract", "/ja/extract?mode=extract"},
		{"/?mode=unknown", "/ja?mode=unknown"},
		{"/about", "/ja/about"},
	}
	for _, tt := range tests {
		t.Run(tt.target, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tt.target, nil)
			req.Header.Set("Accept-Language", "ja-JP,ja;q=0.9")
			rec := httptest.NewRecorder()

			Proxy(rec, req)

			if got := rec.Header().Get("x-middleware-rewrite"); got != tt.want {
				t.Fatalf("expected a rewrite to %q, got %q", tt.want, got)
			}
			if got := rec.Header()["x-middleware-request-"+strings.ToLower(rewrittenHeader)]; len(got) != 1 {
				t.Fatalf("expected the rewritten request to be marked, got %v", got)
			}
			if got := rec.Header().Get("Set-Cookie"); got != "" {
				t.Fatalf("expected no cookie without ?lang=, got %q", got)
			}
		})
	}
}

func TestProxy_RemembersTheQueryLanguage(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/?lang=ja", nil)
	req.Header.Set("Sec-Fetch-Dest", "document")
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

func TestProxy_LeavesTheCookieAloneOnClientRequests(t *testing.T) {
	// A prefetch of a link in the language menu is not a selection.
	req := httptest.NewRequest(http.MethodGet, "/?lang=ja", nil)
	req.Header.Set("Sec-Fetch-Dest", "empty")
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := rec.Header().Get("x-middleware-rewrite"); got != "/ja?lang=ja" {
		t.Fatalf("expected a rewrite to /ja?lang=ja, got %q", got)
	}
	if cookies := rec.Result().Cookies(); len(cookies) != 0 {
		t.Fatalf("expected no cookie, got %v", cookies)
	}
}

func TestProxy_PassesRewrittenRequestsOn(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/ja/extract", nil)
	req.Header.Set(rewrittenHeader, "1")
	rec := httptest.NewRecorder()

	Proxy(rec, req)

	if got := rec.Header().Get("x-middleware-next"); got != "1" {
		t.Fatalf("expected the request to continue, got x-middleware-next %q", got)
	}
}

func TestProxy_RedirectsInternalPathsToTheirPublicURL(t *testing.T) {
	tests := []struct {
		target string
		want   string
	}{
		{"/ja", "/?lang=ja"},
		{"/ja/extract?lang=en", "/?lang=ja&mode=extract"},
		{"/extract", "/?mode=extract"},
		{"/en/about", "/about?lang=en"},
	}
	for _, tt := range tests {
		t.Run(tt.target, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tt.target, nil)
			rec := httptest.NewRecorder()

			Proxy(rec, req)

			if rec.Code != http.StatusPermanentRedirect {
				t.Fatalf("expected status %d, got %d", http.StatusPermanentRedirect, rec.Code)
			}
			if got := rec.Header().Get("Location"); got != tt.want {
				t.Fatalf("expected Location %q, got %q", tt.want, got)
			}
		})
	}
}
