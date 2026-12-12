package proxy

import (
	"cmp"
	"embed"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
)

//go:embed locales/*.json
var localeFiles embed.FS

// fallbackLanguage is used when a request names no interface language.
const fallbackLanguage = "en"

// interfaceLanguages are the languages with a locales/<lang>.json catalog, the
// fallback first. lib/i18n.ts offers the same catalogs.
var interfaceLanguages = mustLoadInterfaceLanguages(localeFiles)

func mustLoadInterfaceLanguages(fsys fs.FS) []string {
	langs, err := loadInterfaceLanguages(fsys)
	if err != nil {
		panic(err)
	}

	return langs
}

func loadInterfaceLanguages(fsys fs.FS) ([]string, error) {
	names, err := fs.Glob(fsys, "locales/*.json")
	if err != nil {
		return nil, err
	}

	langs := make([]string, 0, len(names))
	for _, name := range names {
		langs = append(langs, strings.TrimSuffix(path.Base(name), ".json"))
	}
	slices.SortFunc(langs, func(a, b string) int {
		switch {
		case a == b:
			return 0
		case a == fallbackLanguage:
			return -1
		case b == fallbackLanguage:
			return 1
		default:
			return strings.Compare(a, b)
		}
	})
	if len(langs) == 0 || langs[0] != fallbackLanguage {
		return nil, fmt.Errorf("locales/%s.json is missing", fallbackLanguage)
	}

	return langs, nil
}

// matchLanguage maps a tag such as "ja-JP" to an interface language by its
// primary language subtag.
func matchLanguage(tag string) (string, bool) {
	primary, _, _ := strings.Cut(strings.ToLower(strings.TrimSpace(tag)), "-")
	primary, _, _ = strings.Cut(primary, "_")
	if slices.Contains(interfaceLanguages, primary) {
		return primary, true
	}

	return "", false
}

// matchAcceptLanguage returns the interface language with the highest q-value
// in an Accept-Language header.
func matchAcceptLanguage(header string) (string, bool) {
	type weightedTag struct {
		tag string
		q   float64
	}

	var tags []weightedTag
	for entry := range strings.SplitSeq(header, ",") {
		tag, params, _ := strings.Cut(strings.TrimSpace(entry), ";")
		q := 1.0
		if value, ok := strings.CutPrefix(strings.TrimSpace(params), "q="); ok {
			parsed, err := strconv.ParseFloat(value, 64)
			if err != nil {
				continue
			}
			q = parsed
		}
		if tag != "" && q > 0 {
			tags = append(tags, weightedTag{tag: tag, q: q})
		}
	}
	slices.SortStableFunc(tags, func(a, b weightedTag) int { return cmp.Compare(b.q, a.q) })

	for _, weighted := range tags {
		if lang, ok := matchLanguage(weighted.tag); ok {
			return lang, true
		}
	}

	return "", false
}

// localeSource says where resolveLocale found the language. lib/locale.ts
// reads it: only a query names the language in the canonical URL.
type localeSource string

const (
	sourceQuery    localeSource = "query"
	sourceCookie   localeSource = "cookie"
	sourceHeader   localeSource = "header"
	sourceFallback localeSource = "fallback"
)

// resolveLocale picks the interface language of a page request: ?lang=, then
// the language the visitor chose before, then Accept-Language, then the
// fallback.
func resolveLocale(r *http.Request) (string, localeSource) {
	if lang, ok := matchLanguage(r.URL.Query().Get(localeQueryParam)); ok {
		return lang, sourceQuery
	}
	if cookie, err := r.Cookie(localeCookieName); err == nil {
		if lang, ok := matchLanguage(cookie.Value); ok {
			return lang, sourceCookie
		}
	}
	if lang, ok := matchAcceptLanguage(r.Header.Get("Accept-Language")); ok {
		return lang, sourceHeader
	}

	return fallbackLanguage, sourceFallback
}
