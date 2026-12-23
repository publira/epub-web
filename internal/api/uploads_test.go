package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/publira/epub-web/internal/storage"
	"github.com/publira/epub-web/internal/upload"
)

func TestUploadErrorsHaveDistinctCodes(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{storage.ErrNotFound, http.StatusNotFound, "upload_not_found"},
		{storage.ErrAlreadyExists, http.StatusConflict, "upload_incomplete"},
		{upload.ErrProjects, http.StatusRequestEntityTooLarge, "upload_project_limit"},
		{upload.ErrRequests, http.StatusTooManyRequests, "upload_request_limit"},
		{upload.ErrRate, http.StatusTooManyRequests, "upload_rate_limit"},
		{upload.ErrBusy, http.StatusConflict, "upload_busy"},
		{errConversionBusy, http.StatusServiceUnavailable, "conversion_busy"},
		{upload.ErrKey, http.StatusServiceUnavailable, "upload_key_unavailable"},
		{upload.ErrDecrypt, http.StatusConflict, "upload_decryption_failed"},
	} {
		w := httptest.NewRecorder()
		writeUploadError(w, tc.err)
		var body struct {
			Code string
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Code != tc.code || w.Code != tc.status {
			t.Errorf("%v returned code %q, status %d", tc.err, body.Code, w.Code)
		}
	}
}

func TestUploadJSONRequiresBoundedJSON(t *testing.T) {
	for _, body := range []string{
		`{"project": "invalid"}`,
		`{"project": "[f81d4fae-7dec-41d0-a765-00a0c91e6bf6]"}`,
		`{"project": "URN:UUID:f81d4fae-7dec-41d0-a765-00a0c91e6bf6"}`,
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

func TestUploadJSONAcceptsUUIDFormats(t *testing.T) {
	const want = "f81d4fae-7dec-41d0-a765-00a0c91e6bf6"
	for _, id := range []string{
		want,
		"F81D4FAE-7DEC-41D0-A765-00A0C91E6BF6",
		"{f81d4fae-7dec-41d0-a765-00a0c91e6bf6}",
		"urn:uuid:f81d4fae-7dec-41d0-a765-00a0c91e6bf6",
		"f81d4fae7dec41d0a76500a0c91e6bf6",
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/uploads", strings.NewReader(`{"project":"`+id+`"}`))
		req.Header.Set("Content-Type", "application/json")
		var refs uploadRefs
		if err := readUploadJSON(httptest.NewRecorder(), req, &refs); err != nil || refs.Project.String() != want {
			t.Errorf("UUID %q decoded as %s, %v, want %s", id, refs.Project, err, want)
		}
	}
}

func TestUploadJSONReportsReadDeadlineAsTimeout(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/uploads", deadlineBody{})
	req.Header.Set("Content-Type", "application/json")
	if err := readUploadJSON(httptest.NewRecorder(), req, new(uploadRefs)); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("read deadline was reported as %v", err)
	}

	req = httptest.NewRequest(http.MethodPut, "/api/v1/uploads/draft", deadlineBody{})
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Content-Encoding", "gzip")
	if err := saveDraft(httptest.NewRecorder(), req, upload.Service{}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("read deadline in a compressed draft was reported as %v", err)
	}
}

func TestUploadErrorsDoNotLogProviderDetails(t *testing.T) {
	var logs strings.Builder
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	w := httptest.NewRecorder()
	writeUploadError(w, errors.New("private-title.epub at https://storage.example/file?signature=session-secret"))
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(logs.String(), "temporary upload failed") ||
		!strings.Contains(logs.String(), "operation=temporary_upload error_class=upload_failure") {
		t.Fatal("upload failure did not produce an error response and an operational log")
	}
	t.Setenv("EPUB_WEB_GCS_BUCKET", "")
	t.Setenv("EPUB_WEB_S3_BUCKET", "private-bucket")
	t.Setenv("EPUB_WEB_S3_ENDPOINT", "https://storage.example/?signature=session-secret")
	_, err := storage.FromEnvironment(t.Context())
	if err == nil {
		t.Fatal("invalid storage configuration was accepted")
	}
	storageResponse := httptest.NewRecorder()
	writeUploadError(storageResponse, err)
	if storageResponse.Code != http.StatusServiceUnavailable ||
		!strings.Contains(logs.String(), `backend=s3 operation="configure storage" error_class=invalid_configuration error="EPUB_WEB_S3_ENDPOINT`) {
		t.Fatal("storage failure did not record its scrubbed cause and backend")
	}
	build := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/build", nil)
	writeBuild(build, req, BuildRequest{Title: "private-title", Language: "private-language"}, nil, nil)
	for _, marker := range []string{"private-title", "private-language", "private-bucket", "storage.example", "session-secret"} {
		if strings.Contains(logs.String(), marker) || strings.Contains(w.Body.String(), marker) || strings.Contains(storageResponse.Body.String(), marker) {
			t.Fatal("upload failure exposed private details")
		}
	}
}
