package config

import (
	"net/netip"
	"os"
	"strconv"
	"strings"
)

const (
	DefaultMaxUploadSessions          = 120
	DefaultMaxUploadSessionsPerClient = 10
)

// MaxUploadSessions is how many new upload sessions the whole deployment
// admits each hour. 0 means unlimited.
func MaxUploadSessions() int {
	return nonNegativeInt(os.Getenv("EPUB_WEB_MAX_UPLOAD_SESSIONS"), DefaultMaxUploadSessions)
}

// MaxUploadSessionsPerClient is how many new upload sessions one client
// address admits each hour. It applies only with TrustedProxies, since the
// client address is unknown without them. 0 means unlimited.
func MaxUploadSessionsPerClient() int {
	return nonNegativeInt(os.Getenv("EPUB_WEB_MAX_UPLOAD_SESSIONS_PER_CLIENT"), DefaultMaxUploadSessionsPerClient)
}

func nonNegativeInt(value string, fallback int) int {
	n, err := strconv.Atoi(value)
	if err != nil || n < 0 {
		return fallback
	}
	return n
}

// TrustedProxies are the addresses, from the comma-separated IP addresses and
// CIDR prefixes in EPUB_WEB_TRUSTED_PROXIES, whose X-Forwarded-For entries
// name the client. Unset or malformed, no proxy is trusted and the client
// address is unknown.
func TrustedProxies() []netip.Prefix {
	var prefixes []netip.Prefix
	for s := range strings.SplitSeq(os.Getenv("EPUB_WEB_TRUSTED_PROXIES"), ",") {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(s)
		if err != nil {
			addr, addrErr := netip.ParseAddr(s)
			if addrErr != nil || addr.Zone() != "" {
				return nil
			}
			prefix = netip.PrefixFrom(addr, addr.BitLen())
		}
		addr := prefix.Addr()
		if addr.Is4In6() {
			if prefix.Bits() < 96 {
				return nil
			}
			prefix = netip.PrefixFrom(addr.Unmap(), prefix.Bits()-96)
		}
		prefixes = append(prefixes, prefix.Masked())
	}
	return prefixes
}
