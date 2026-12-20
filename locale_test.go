package proxy

import (
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

func TestInterfaceLanguages_FallbackFirst(t *testing.T) {
	if len(interfaceLanguages) < 2 || interfaceLanguages[0] != fallbackLanguage || !slices.Contains(interfaceLanguages, "ja") {
		t.Fatalf("expected %q first and ja among the languages, got %v", fallbackLanguage, interfaceLanguages)
	}
}

func TestLoadInterfaceLanguages_RequiresTheFallback(t *testing.T) {
	fsys := fstest.MapFS{
		"locales/ja.json": {Data: []byte(`{}`)},
	}

	if _, err := loadInterfaceLanguages(fsys); err == nil {
		t.Fatal("expected an error without the fallback catalog")
	}
}

func TestInterfaceLanguages_AreAllExportedToTheApp(t *testing.T) {
	registry, err := os.ReadFile("locales/index.ts")
	if err != nil {
		t.Fatal(err)
	}

	_, declaration, found := strings.Cut(string(registry), "export const locales = [")
	appLocales, _, closed := strings.Cut(declaration, "]")
	if !found || !closed {
		t.Fatal("locales/index.ts does not export a locales array")
	}

	for _, lang := range interfaceLanguages {
		if !strings.Contains(appLocales, `"`+lang+`"`) {
			t.Errorf("locales/index.ts does not register %q, so the app cannot offer it", lang)
		}
	}
}

func TestResolveLocale(t *testing.T) {
	cases := []struct {
		name           string
		target         string
		cookie         string
		acceptLanguage string
		want           string
		wantSource     localeSource
	}{
		{name: "fallback", target: "/", want: "en", wantSource: sourceFallback},
		{name: "accept-language", target: "/", acceptLanguage: "fr-FR, ja-JP;q=0.8, en;q=0.5", want: "ja", wantSource: sourceHeader},
		{name: "accept-language q order", target: "/", acceptLanguage: "en;q=0.2, ja;q=0.9", want: "ja", wantSource: sourceHeader},
		{name: "accept-language q zero", target: "/", acceptLanguage: "ja;q=0, fr", want: "en", wantSource: sourceFallback},
		{name: "accept-language underscore", target: "/", acceptLanguage: "ja_JP", want: "ja", wantSource: sourceHeader},
		{name: "query over accept-language", target: "/?lang=en", acceptLanguage: "ja", want: "en", wantSource: sourceQuery},
		{name: "query region", target: "/?lang=ja-JP", want: "ja", wantSource: sourceQuery},
		{name: "unsupported query", target: "/?lang=fr", acceptLanguage: "ja", want: "ja", wantSource: sourceHeader},
		{name: "cookie over accept-language", target: "/", cookie: "ja", acceptLanguage: "en", want: "ja", wantSource: sourceCookie},
		{name: "query over cookie", target: "/?lang=en", cookie: "ja", want: "en", wantSource: sourceQuery},
		{name: "unsupported cookie", target: "/", cookie: "fr", acceptLanguage: "ja", want: "ja", wantSource: sourceHeader},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.target, nil)
			if tc.cookie != "" {
				req.AddCookie(&http.Cookie{Name: localeCookieName, Value: tc.cookie})
			}
			if tc.acceptLanguage != "" {
				req.Header.Set("Accept-Language", tc.acceptLanguage)
			}

			got, source := resolveLocale(req)
			if got != tc.want || source != tc.wantSource {
				t.Fatalf("expected (%q, %q), got (%q, %q)", tc.want, tc.wantSource, got, source)
			}
		})
	}
}
