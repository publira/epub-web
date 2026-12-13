package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDraftEndpointsRequireAnUploadSession(t *testing.T) {
	t.Setenv("EPUB_WEB_S3_BUCKET", "temporary-books")
	t.Setenv("EPUB_WEB_UPLOAD_SESSION_SECRET", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
	for method, handler := range map[string]http.Handler{
		http.MethodPost: ReadDraft, http.MethodPut: SaveDraft, http.MethodDelete: DiscardDraft,
	} {
		t.Run(method, func(t *testing.T) {
			req := httptest.NewRequest(method, "/api/v1/uploads/draft", strings.NewReader("{}"))
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			req.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, req)
			if response.Code != http.StatusUnauthorized ||
				!strings.Contains(response.Body.String(), "upload_session_expired") ||
				response.Header().Get("Cache-Control") != "private, no-store" {
				t.Fatalf("unexpected response: %d %s", response.Code, response.Body.String())
			}
		})
	}
}

func TestDraftWritesRejectCrossOrigin(t *testing.T) {
	for method, handler := range map[string]http.Handler{
		http.MethodPut: SaveDraft, http.MethodDelete: DiscardDraft,
	} {
		t.Run(method, func(t *testing.T) {
			req := httptest.NewRequest(method, "/api/v1/uploads/draft", strings.NewReader("{}"))
			req.Header.Set("Sec-Fetch-Site", "same-site")
			req.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, req)
			if response.Code != http.StatusForbidden {
				t.Fatalf("cross-origin request returned %d", response.Code)
			}
		})
	}
}
