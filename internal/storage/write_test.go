package storage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestWriteDoesNotPublishPartialOutput(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	setStorageEnvironment(t, server.URL)
	store := newStore(t)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	output := newKey(t, store, Output)

	errProduce := errors.New("encoder failed")
	err := store.Write(t.Context(), output, WriteOptions{}, func(w io.Writer) error {
		if _, err := io.WriteString(w, "partial"); err != nil {
			return err
		}
		return errProduce
	})
	if !errors.Is(err, errProduce) {
		t.Fatalf("Write returned %v, want encoder error", err)
	}
	assertEmpty(t, dir)
	err = store.Write(t.Context(), output, WriteOptions{MaxBytes: 3}, func(w io.Writer) error {
		// An encoder that ignores a failed write must never publish the prefix.
		_, _ = io.WriteString(w, "out")
		_, _ = io.WriteString(w, "put")
		return nil
	})
	if !errors.Is(err, ErrObjectTooLarge) {
		t.Fatalf("Write returned %v, want size error", err)
	}
	assertEmpty(t, dir)

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	err = store.Write(ctx, output, WriteOptions{}, func(w io.Writer) error {
		cancel()
		_, err := io.WriteString(w, "after cancellation")
		return err
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Write returned %v, want cancellation", err)
	}
	assertEmpty(t, dir)
	if requests.Load() != 0 {
		t.Fatal("an incomplete output was sent to storage")
	}

	err = store.Write(t.Context(), output, WriteOptions{}, func(w io.Writer) error {
		_, err := io.WriteString(w, "complete")
		return err
	})
	if err == nil || requests.Load() != 1 {
		t.Fatalf("expected provider error for completed output, got %v", err)
	}
	assertEmpty(t, dir)
}

func TestCanceledMultipartWriteAbortsUpload(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	var aborted atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch {
		case r.Method == http.MethodPost && q.Has("uploads"):
			w.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(w, "<InitiateMultipartUploadResult><UploadId>test-upload</UploadId></InitiateMultipartUploadResult>")
		case r.Method == http.MethodPut && q.Get("uploadId") == "test-upload" && q.Get("partNumber") == "1":
			if _, err := io.Copy(io.Discard, r.Body); err != nil {
				t.Error("could not read uploaded part")
			}
			cancel()
			<-r.Context().Done()
		case r.Method == http.MethodDelete && q.Get("uploadId") == "test-upload":
			aborted.Store(true)
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected request during canceled multipart write: %s", r.Method)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()
	setStorageEnvironment(t, server.URL)
	store := newStore(t)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	key := newKey(t, store, Output)

	err := store.Write(ctx, key, WriteOptions{}, func(w io.Writer) error {
		part := strings.Repeat("x", 1<<20)
		for range testOutputParts {
			if _, err := io.WriteString(w, part); err != nil {
				return err
			}
		}
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Write returned %v, want cancellation", err)
	}
	if !aborted.Load() {
		t.Fatal("multipart upload was not aborted after cancellation")
	}
	assertEmpty(t, dir)
}

func assertEmpty(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatal("temporary spool files remain after Write")
	}
}
