package api

import (
	"errors"
	"log/slog"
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

func TestUploadErrorsDoNotLogProviderDetails(t *testing.T) {
	var logs strings.Builder
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	w := httptest.NewRecorder()
	writeUploadError(w, errors.New("private-title.epub at https://storage.example/file?signature=session-secret"))
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(logs.String(), "temporary upload failed") {
		t.Fatal("upload failure did not produce an error response and an operational log")
	}
	build := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/build", nil)
	writeBuild(build, req, BuildRequest{Title: "private-title", Language: "private-language"}, nil, 0, nil)
	for _, marker := range []string{"private-title", "private-language", "storage.example", "session-secret"} {
		if strings.Contains(logs.String(), marker) || strings.Contains(w.Body.String(), marker) {
			t.Fatal("upload failure exposed private details")
		}
	}
}
