package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/publira/epub-web/internal/extract"
)

func TestMultipartInspection(t *testing.T) {
	req := newMultipartRequest(t, []byte("broken EPUB"))
	req.URL.Path = "/api/v1/inspect"
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	res := httptest.NewRecorder()
	Inspect.ServeHTTP(res, req)
	var report extract.Inspection
	if err := json.Unmarshal(res.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if res.Code != http.StatusOK || res.Header().Get("Cache-Control") != "private, no-store" ||
		len(report.Findings) != 2 || report.Findings[0].Code != "archive" {
		t.Fatalf("unexpected inspection response: %d %s", res.Code, res.Body)
	}
}
