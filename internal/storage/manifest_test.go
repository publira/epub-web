package storage

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSaveManifestUsesConditionalWrites(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Header.Get("If-None-Match") == "*":
			w.WriteHeader(http.StatusOK)
		case r.Header.Get("If-Match") == `"old"`:
			w.WriteHeader(http.StatusPreconditionFailed)
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()
	setStorageEnvironment(t, server.URL)
	store := newStore(t)
	key := newKey(t, store, Manifest)
	if err := store.SaveManifest(t.Context(), key, "", []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveManifest(t.Context(), key, `"old"`, []byte("{}")); !errors.Is(err, ErrManifestConflict) {
		t.Fatalf("stale manifest was not rejected: %v", err)
	}
}
