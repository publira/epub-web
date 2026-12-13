package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/publira/epub-web/internal/upload"
)

func TestUploadJSONRequiresBoundedJSON(t *testing.T) {
	for _, body := range []string{
		`{"project": "invalid"}`,
		`{"unexpected": true}`,
		`{} {}`,
		`{}` + strings.Repeat(" ", uploadJSONLimit),
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/uploads", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if err := readUploadJSON(httptest.NewRecorder(), req, new(uploadRefs)); !errors.Is(err, upload.ErrInvalid) {
			t.Fatalf("invalid upload body was accepted: %v", err)
		}
	}
}
