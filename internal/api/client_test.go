package api

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestClientAddress(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("2001:db8::/32")}
	tests := []struct {
		name    string
		headers []string
		trusted []netip.Prefix
		want    string
	}{
		{"no trusted proxies ignores the header", []string{"203.0.113.7"}, nil, ""},
		{"no header", nil, trusted, ""},
		{"single entry", []string{"203.0.113.7"}, trusted, "203.0.113.7"},
		{"skips trusted proxies", []string{"203.0.113.7, 10.1.2.3, 10.4.5.6"}, trusted, "203.0.113.7"},
		{"ignores entries the client sent", []string{"198.51.100.1, 203.0.113.7, 10.1.2.3"}, trusted, "203.0.113.7"},
		{"joins repeated headers", []string{"198.51.100.1", "203.0.113.7", "10.1.2.3"}, trusted, "203.0.113.7"},
		{"falls back to the leftmost entry", []string{"10.9.9.9, 10.1.2.3"}, trusted, "10.9.9.9"},
		{"reads a port", []string{"203.0.113.7:4711, 10.1.2.3"}, trusted, "203.0.113.7"},
		{"reads a bracketed IPv6 address with a port", []string{"[2001:db9::1]:4711"}, trusted, "2001:db9::1"},
		{"unmaps an IPv4-mapped address", []string{"::ffff:203.0.113.7, ::ffff:10.1.2.3"}, trusted, "203.0.113.7"},
		{"stops at an entry it cannot read", []string{"203.0.113.7, unknown, 10.1.2.3"}, trusted, ""},
		{"does not read past it", []string{"203.0.113.7, _hidden"}, trusted, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/api/v1/uploads", nil)
			for _, value := range tt.headers {
				r.Header.Add("X-Forwarded-For", value)
			}
			addr, ok := clientAddress(r, tt.trusted)
			if tt.want == "" {
				if ok {
					t.Fatalf("expected an unknown client, got %v", addr)
				}
				return
			}
			if !ok || addr != netip.MustParseAddr(tt.want) {
				t.Fatalf("expected %s, got %v (%v)", tt.want, addr, ok)
			}
		})
	}
}

func TestUploadClient(t *testing.T) {
	trusted := []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}
	secret := []byte(strings.Repeat("k", 32))
	name := func(forwardedFor string, secret []byte) string {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/uploads", nil)
		r.Header.Set("X-Forwarded-For", forwardedFor)
		return uploadClient(r, trusted, secret)
	}

	if got := name("203.0.113.7", secret); got == "" || strings.Contains(got, "203.0.113.7") {
		t.Fatalf("expected an opaque client name, got %q", got)
	}
	if name("203.0.113.7", secret) != name("203.0.113.7, 10.1.2.3", secret) {
		t.Fatal("expected the same client behind a trusted proxy")
	}
	if name("203.0.113.7", secret) == name("203.0.113.8", secret) {
		t.Fatal("expected IPv4 clients to differ by address")
	}
	if name("2001:db8:1:2::1", secret) != name("2001:db8:1:2:ffff::9", secret) {
		t.Fatal("expected IPv6 clients in one /64 to share a name")
	}
	if name("2001:db8:1:2::1", secret) == name("2001:db8:1:3::1", secret) {
		t.Fatal("expected IPv6 clients in different /64s to differ")
	}
	if name("203.0.113.7", secret) == name("203.0.113.7", []byte(strings.Repeat("s", 32))) {
		t.Fatal("expected the name to depend on the secret")
	}
	if got := name("unknown", secret); got != "" {
		t.Fatalf("expected no name for an unknown client, got %q", got)
	}
}
