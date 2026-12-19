package config

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
)

// configCase is one entry of testdata/cases.json, which lib/config.test.ts
// runs as well. A null env leaves the variable unset.
type configCase struct {
	Env  *string         `json:"env"`
	Want json.RawMessage `json:"want"`
}

func loadCases(t *testing.T) map[string][]configCase {
	t.Helper()

	data, err := os.ReadFile("testdata/cases.json")
	if err != nil {
		t.Fatal(err)
	}

	var cases map[string][]configCase
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}

	return cases
}

func setEnv(t *testing.T, name string, value *string) {
	t.Helper()

	// t.Setenv restores the previous value when the test ends.
	t.Setenv(name, "")
	if value == nil {
		if err := os.Unsetenv(name); err != nil {
			t.Fatal(err)
		}
		return
	}
	t.Setenv(name, *value)
}

func caseName(c configCase) string {
	if c.Env == nil {
		return "unset"
	}

	return "env=" + quote(*c.Env)
}

func quote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

func runInt64Cases(t *testing.T, name string, get func() int64) {
	t.Helper()

	cases := loadCases(t)[name]
	if len(cases) == 0 {
		t.Fatalf("no cases for %s", name)
	}
	for _, c := range cases {
		t.Run(caseName(c), func(t *testing.T) {
			var want int64
			if err := json.Unmarshal(c.Want, &want); err != nil {
				t.Fatal(err)
			}
			setEnv(t, name, c.Env)
			if got := get(); got != want {
				t.Fatalf("%s: expected %d, got %d", name, want, got)
			}
		})
	}
}

func TestMaxUploadSize(t *testing.T) {
	// The cases are in MiB, the unit of the variable and of the UI.
	runInt64Cases(t, "EPUB_WEB_MAX_UPLOAD_SIZE", func() int64 { return MaxUploadSize() / (1024 * 1024) })
}

func TestMaxPages(t *testing.T) {
	runInt64Cases(t, "EPUB_WEB_MAX_PAGES", func() int64 { return int64(MaxPages()) })
}

func TestMaxAssetBytes(t *testing.T) {
	runInt64Cases(t, "EPUB_WEB_MAX_ASSET_BYTES", MaxAssetBytes)
}

func TestMaxImagePixels(t *testing.T) {
	runInt64Cases(t, "EPUB_WEB_MAX_IMAGE_PIXELS", MaxImagePixels)
}

func TestMaxImageLongEdge(t *testing.T) {
	runInt64Cases(t, "EPUB_WEB_MAX_IMAGE_LONG_EDGE", MaxImageLongEdge)
}

func TestRequestTimeout(t *testing.T) {
	// The cases are in milliseconds, the unit the UI receives.
	runInt64Cases(t, "EPUB_WEB_REQUEST_TIMEOUT", func() int64 { return RequestTimeout().Milliseconds() })
}

func TestSupportedLanguages(t *testing.T) {
	const name = "EPUB_WEB_SUPPORTED_LANGUAGES"
	for _, c := range loadCases(t)[name] {
		t.Run(caseName(c), func(t *testing.T) {
			var want []string
			if err := json.Unmarshal(c.Want, &want); err != nil {
				t.Fatal(err)
			}
			setEnv(t, name, c.Env)
			if got := SupportedLanguages(); !slices.Equal(got, want) {
				t.Fatalf("expected %v, got %v", want, got)
			}
		})
	}
}

func TestConversionLimits(t *testing.T) {
	for _, setting := range []struct {
		name     string
		get      func() int64
		fallback int64
	}{
		{"EPUB_WEB_MAX_CONVERSIONS", MaxConversions, DefaultMaxConversions},
		{"EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES", MaxConversionScratchBytes, DefaultMaxConversionScratchBytes},
	} {
		t.Run(setting.name, func(t *testing.T) {
			for _, tc := range []struct {
				env  string
				want int64
			}{
				{"", setting.fallback},
				{"-1", setting.fallback},
				{"invalid", setting.fallback},
				{"9223372036854775808", setting.fallback},
				{"0", 0},
				{"4", 4},
			} {
				t.Run("env="+quote(tc.env), func(t *testing.T) {
					t.Setenv(setting.name, tc.env)
					if got := setting.get(); got != tc.want {
						t.Fatalf("expected %d, got %d", tc.want, got)
					}
				})
			}
		})
	}
}

func TestWorkers(t *testing.T) {
	tests := []struct {
		env  string
		want int
	}{
		{"", DefaultWorkers},
		{"4", 4},
		{"0", DefaultWorkers},
		{"-1", DefaultWorkers},
		{"invalid", DefaultWorkers},
	}
	for _, tt := range tests {
		t.Run("env="+quote(tt.env), func(t *testing.T) {
			t.Setenv("EPUB_WEB_WORKERS", tt.env)
			if got := Workers(); got != tt.want {
				t.Fatalf("expected %d, got %d", tt.want, got)
			}
		})
	}
}
