package config

import (
	"net/netip"
	"slices"
	"testing"
)

func TestMaxUploadSessions(t *testing.T) {
	tests := []struct {
		env  string
		want int
	}{
		{"", DefaultMaxUploadSessions},
		{"500", 500},
		{"0", 0},
		{"-1", DefaultMaxUploadSessions},
		{"1.5", DefaultMaxUploadSessions},
		{"invalid", DefaultMaxUploadSessions},
	}
	for _, tt := range tests {
		t.Run("env="+quote(tt.env), func(t *testing.T) {
			t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", tt.env)
			if got := MaxUploadSessions(); got != tt.want {
				t.Fatalf("expected %d, got %d", tt.want, got)
			}
		})
	}
}

func TestMaxUploadSessionsPerClient(t *testing.T) {
	tests := []struct {
		env  string
		want int
	}{
		{"", DefaultMaxUploadSessionsPerClient},
		{"3", 3},
		{"0", 0},
		{"-1", DefaultMaxUploadSessionsPerClient},
		{"invalid", DefaultMaxUploadSessionsPerClient},
	}
	for _, tt := range tests {
		t.Run("env="+quote(tt.env), func(t *testing.T) {
			t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS_PER_CLIENT", tt.env)
			if got := MaxUploadSessionsPerClient(); got != tt.want {
				t.Fatalf("expected %d, got %d", tt.want, got)
			}
		})
	}
}

func TestTrustedProxies(t *testing.T) {
	tests := []struct {
		env  string
		want []string
	}{
		{"", nil},
		{" , ", nil},
		{"10.0.0.1", []string{"10.0.0.1/32"}},
		{"10.0.0.0/8, 2001:db8::/32", []string{"10.0.0.0/8", "2001:db8::/32"}},
		{"192.168.1.7/24", []string{"192.168.1.0/24"}},
		{"::1", []string{"::1/128"}},
		{"::ffff:10.0.0.1", []string{"10.0.0.1/32"}},
		{"::ffff:10.0.0.0/104", []string{"10.0.0.0/8"}},
		{"::/64", []string{"::/64"}},
		{"10.0.0.1,invalid", nil},
		{"10.0.0.0/33", nil},
		{"fe80::1%eth0", nil},
		{"::ffff:0.0.0.0/64", nil},
	}
	for _, tt := range tests {
		t.Run("env="+quote(tt.env), func(t *testing.T) {
			t.Setenv("EPUB_WEB_TRUSTED_PROXIES", tt.env)
			var want []netip.Prefix
			for _, s := range tt.want {
				want = append(want, netip.MustParsePrefix(s))
			}
			if got := TrustedProxies(); !slices.Equal(got, want) {
				t.Fatalf("expected %v, got %v", want, got)
			}
		})
	}
}
