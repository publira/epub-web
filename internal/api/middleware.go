package api

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/logging"
)

type responseStatusWriter struct {
	http.ResponseWriter
	status int
}

func (rw *responseStatusWriter) WriteHeader(status int) {
	rw.status = status
	rw.ResponseWriter.WriteHeader(status)
}

// Unwrap lets http.ResponseController reach the server's writer.
func (rw *responseStatusWriter) Unwrap() http.ResponseWriter {
	return rw.ResponseWriter
}

func withLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rw := &responseStatusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rw, r)
		// Log the route path without its query string or request headers.
		slog.Info("request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", rw.status,
			"duration", time.Since(start),
		)
	})
}

func withFetchSiteCheck(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodDelete {
			fetchSite := r.Header.Get("Sec-Fetch-Site")
			if fetchSite != "same-origin" {
				writeJSONError(w, http.StatusForbidden, "forbidden", "Only same-origin requests are allowed.")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func withLimit(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		maxSize := config.MaxUploadSize()
		if maxSize > 0 {
			r.Body = http.MaxBytesReader(w, r.Body, maxSize)
		}

		if err := r.ParseMultipartForm(10 << 20); err != nil {
			if timedOut(r.Context(), err) {
				_ = writeHandledRequestError(w, newRequestTimeoutError(err))
				return
			}
			slog.Warn("request too large", "operation", "parse_multipart",
				"error_class", logging.ErrorClass(err, "invalid_multipart"))
			writeJSONError(w, http.StatusRequestEntityTooLarge, "request_too_large", "Request too large.")
			return
		}
		// Under withTimeout the handler can outlive the response, so remove the
		// spilled temporary files when it returns.
		defer func() { _ = r.MultipartForm.RemoveAll() }()

		next.ServeHTTP(w, r)
	}
}

type bufferedResponseWriter struct {
	body        bytes.Buffer
	header      http.Header
	status      int
	wroteHeader bool
	mu          sync.Mutex
}

func newBufferedResponseWriter() *bufferedResponseWriter {
	return &bufferedResponseWriter{
		header: make(http.Header),
		status: http.StatusOK,
	}
}

func (w *bufferedResponseWriter) Header() http.Header {
	return w.header
}

func (w *bufferedResponseWriter) WriteHeader(status int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.wroteHeader {
		return
	}
	w.status = status
	w.wroteHeader = true
}

func (w *bufferedResponseWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.wroteHeader {
		w.wroteHeader = true
	}
	return w.body.Write(p)
}

func withTimeout(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		timeout := config.RequestTimeout()
		if timeout <= 0 {
			next.ServeHTTP(w, r)
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		// A body still arriving at the deadline fails to read rather than
		// keeping the handler, and the connection, waiting on the client.
		deadline, _ := ctx.Deadline()
		setReadDeadline(w, deadline)

		bw := newBufferedResponseWriter()
		done := make(chan struct{})

		go func() {
			next.ServeHTTP(bw, r.WithContext(ctx))
			close(done)
		}()

		select {
		case <-done:
			for key, values := range bw.header {
				for _, value := range values {
					w.Header().Add(key, value)
				}
			}
			w.WriteHeader(bw.status)
			_, _ = w.Write(bw.body.Bytes())
		case <-ctx.Done():
			slog.Warn("request timeout", "path", r.URL.Path, "timeout", timeout)
			writeJSONError(w, http.StatusGatewayTimeout, "request_timeout", "Request timed out.")
		}
	}
}
