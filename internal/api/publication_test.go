package api

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/publira/epub"
)

func publicationForm(t *testing.T, title, language string, authors []string) *http.Request {
	t.Helper()
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	for _, field := range append([][2]string{{"title", title}, {"language", language}, {"cover", "true"}}, authorFields(authors)...) {
		if err := writer.WriteField(field[0], field[1]); err != nil {
			t.Fatal(err)
		}
	}
	part, err := writer.CreateFormFile("images", "page.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(testPNGWithSize(t, 40, 60)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return conversionRequest(t, "/api/build", writer.FormDataContentType(), body)
}

func authorFields(authors []string) [][2]string {
	fields := make([][2]string, len(authors))
	for i, name := range authors {
		fields[i] = [2]string{"authors", name}
	}
	return fields
}

func TestBuildRejectsInvalidPublicationFields(t *testing.T) {
	t.Setenv("EPUB_WEB_SUPPORTED_LANGUAGES", "ja,en")
	long := strings.Repeat("a", 4097)
	for _, test := range []struct {
		name, title, language string
		authors               []string
		code                  string
	}{
		{"control character in the title", "Bo\x01ok", "en", nil, "invalid_metadata"},
		{"long title", long, "en", nil, "invalid_metadata"},
		{"control character in an author", "Book", "en", []string{"Alice", "B\x01ob"}, "invalid_metadata"},
		{"long author", "Book", "en", []string{long}, "invalid_metadata"},
		{"too many authors", "Book", "en", slices.Repeat([]string{"Alice"}, 17), "invalid_metadata"},
		{"malformed language", "Book", "xx yy", nil, "invalid_language"},
		{"malformed form of a supported language", "Book", "en US", nil, "invalid_language"},
		{"unsupported language", "Book", "fr", nil, "invalid_language"},
	} {
		t.Run(test.name, func(t *testing.T) {
			payload, err := json.Marshal(map[string]any{"title": test.title, "language": test.language, "authors": test.authors})
			if err != nil {
				t.Fatal(err)
			}
			for transport, req := range map[string]*http.Request{
				"multipart": publicationForm(t, test.title, test.language, test.authors),
				"JSON":      conversionRequest(t, "/api/build", "application/json", bytes.NewReader(payload)),
			} {
				rec := httptest.NewRecorder()
				Build.ServeHTTP(rec, req)
				if rec.Code != http.StatusBadRequest || decodeErrorResponse(t, rec).Code != test.code {
					t.Errorf("%s response = %d %s, want %s", transport, rec.Code, rec.Body.String(), test.code)
				}
			}
		})
	}
}

func TestBuildAcceptsPublicationFieldsAtTheirLimits(t *testing.T) {
	t.Setenv("EPUB_WEB_SUPPORTED_LANGUAGES", "ja,en")
	title := strings.Repeat("a", 4096)
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, publicationForm(t, title, "en-US", slices.Repeat([]string{"著者"}, 16)))
	if rec.Code != http.StatusOK {
		t.Fatalf("build response = %d %s", rec.Code, rec.Body.String())
	}
	doc, err := epub.Decode(bytes.NewReader(rec.Body.Bytes()), int64(rec.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if doc.Metadata.Language != "en-US" || doc.Metadata.Title != title || len(doc.Metadata.Creators) != 16 {
		t.Fatalf("publication fields were lost: %q, %d creators", doc.Metadata.Language, len(doc.Metadata.Creators))
	}

	t.Run("EPUBCheck", func(t *testing.T) {
		checker, err := exec.LookPath("epubcheck")
		if err != nil {
			t.Skip("epubcheck is not on PATH")
		}
		filename := filepath.Join(t.TempDir(), "language.epub")
		if err := os.WriteFile(filename, rec.Body.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.CommandContext(t.Context(), checker, "--failonwarnings", filename).CombinedOutput(); err != nil {
			t.Fatalf("EPUBCheck: %v\n%s", err, out)
		}
	})
}
