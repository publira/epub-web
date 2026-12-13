package api

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

type unreadableEPUBSize struct {
	*bytes.Reader
}

func (unreadableEPUBSize) Seek(int64, int) (int64, error) {
	return 0, errors.New("cannot seek input")
}

func TestWriteExtractReportsInputSizeFailure(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/extract", nil)
	rec := httptest.NewRecorder()
	writeExtract(rec, req, unreadableEPUBSize{bytes.NewReader(nil)}, "book.epub", 0)

	want := ErrorResponse{Code: "read_epub_size_failed", Message: "Failed to read EPUB file size."}
	if got := decodeErrorResponse(t, rec); rec.Code != http.StatusInternalServerError || got != want {
		t.Fatalf("got HTTP %d and %+v, want HTTP 500 and %+v", rec.Code, got, want)
	}
}
