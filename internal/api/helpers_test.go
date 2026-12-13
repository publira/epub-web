package api

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseBuildRequest_Defaults(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/build", bytes.NewBuffer(nil))
	req.Header.Set("Content-Type", "multipart/form-data; boundary=unused")

	parsed := parseBuildRequest(req)
	if parsed.Title != "Untitled" {
		t.Fatalf("expected default title %q, got %q", "Untitled", parsed.Title)
	}
	if len(parsed.Authors) != 0 {
		t.Fatalf("expected default authors length %d, got %d", 0, len(parsed.Authors))
	}
	if parsed.Direction != "rtl" {
		t.Fatalf("expected default direction %q, got %q", "rtl", parsed.Direction)
	}
	if parsed.Layout != "pre-paginated" {
		t.Fatalf("expected default layout %q, got %q", "pre-paginated", parsed.Layout)
	}
	if parsed.Spread != "right" {
		t.Fatalf("expected default spread %q, got %q", "right", parsed.Spread)
	}
	if parsed.Language != "ja" {
		t.Fatalf("expected default language %q, got %q", "ja", parsed.Language)
	}
	if parsed.Cover {
		t.Fatalf("expected default cover %v, got %v", false, parsed.Cover)
	}
}

func TestParseBuildRequest_AuthorsAreTrimmed(t *testing.T) {
	body := strings.NewReader("title=Book&authors=%20Alice%20&authors=%20Bob%20")
	req := httptest.NewRequest(http.MethodPost, "/api/build", body)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	parsed := parseBuildRequest(req)
	if len(parsed.Authors) != 2 {
		t.Fatalf("expected 2 authors, got %d", len(parsed.Authors))
	}
	if parsed.Authors[0] != "Alice" || parsed.Authors[1] != "Bob" {
		t.Fatalf("expected authors %q and %q, got %q", "Alice", "Bob", parsed.Authors)
	}
}

func TestParseBuildRequest_LanguageAndCover(t *testing.T) {
	body := strings.NewReader("title=Book&language=en&cover=true")
	req := httptest.NewRequest(http.MethodPost, "/api/build", body)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	parsed := parseBuildRequest(req)
	if parsed.Language != "en" {
		t.Fatalf("expected language %q, got %q", "en", parsed.Language)
	}
	if !parsed.Cover {
		t.Fatalf("expected cover %v, got %v", true, parsed.Cover)
	}
}

func TestAsRequestError_WithWrappedError(t *testing.T) {
	wrapped := errors.Join(errors.New("extra"), newBadRequestError("invalid_image", "Failed to parse image dimensions.", errors.New("decode error")))

	reqErr, ok := asRequestError(wrapped)
	if !ok {
		t.Fatal("expected wrapped requestError to be detected")
	}
	if reqErr.code != "invalid_image" {
		t.Fatalf("expected code %q, got %q", "invalid_image", reqErr.code)
	}
}
