package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestObjectConversionRejectsForeignOrigin(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "https://books.example/api/build", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.Header.Set("Origin", "https://foreign.example")
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin conversion returned %d", rec.Code)
	}
}
