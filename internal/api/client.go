package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/netip"
	"strings"
)

// clientAddress reads the client address from the X-Forwarded-For entries
// that trusted proxies appended. It walks the entries from the right, past
// the trusted proxies, to the first address they did not vouch for; entries
// further left are whatever the client sent. With no trusted proxies the
// header is entirely client-controlled, since Next.js sets it only when it is
// absent, and the address is unknown.
func clientAddress(r *http.Request, trusted []netip.Prefix) (netip.Addr, bool) {
	if len(trusted) == 0 {
		return netip.Addr{}, false
	}
	var entries []string
	for _, value := range r.Header.Values("X-Forwarded-For") {
		entries = append(entries, strings.Split(value, ",")...)
	}
	for i := len(entries) - 1; i >= 0; i-- {
		addr, ok := parseForwardedAddr(entries[i])
		if !ok {
			return netip.Addr{}, false
		}
		if i == 0 || !isTrusted(addr, trusted) {
			return addr, true
		}
	}
	return netip.Addr{}, false
}

// parseForwardedAddr reads an X-Forwarded-For entry, which some proxies write
// with a port.
func parseForwardedAddr(entry string) (netip.Addr, bool) {
	entry = strings.TrimSpace(entry)
	addr, err := netip.ParseAddr(entry)
	if err != nil {
		addrPort, portErr := netip.ParseAddrPort(entry)
		if portErr != nil {
			return netip.Addr{}, false
		}
		addr = addrPort.Addr()
	}
	return addr.Unmap().WithZone(""), true
}

func isTrusted(addr netip.Addr, trusted []netip.Prefix) bool {
	for _, prefix := range trusted {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// uploadClient names the client of an upload request for its per-client
// admission allowance, or returns "" when the client address is unknown. An
// IPv6 client is named by its /64, which a single host commonly holds whole.
// The name is keyed with the session secret, so the bucket keeps no client
// addresses.
func uploadClient(r *http.Request, trusted []netip.Prefix, secret []byte) string {
	addr, ok := clientAddress(r, trusted)
	if !ok {
		return ""
	}
	bits := 32
	if addr.Is6() {
		bits = 64
	}
	prefix := netip.PrefixFrom(addr, bits).Masked()
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("epub-web-upload-client\x00" + prefix.String()))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)[:16])
}
