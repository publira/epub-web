package storage

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/publira/epub-web/internal/logging"
)

// OperationError contains only storage diagnostics safe to include in logs.
type OperationError struct {
	backend   string
	operation string
	class     string
	status    int
	err       error
}

func (e *OperationError) Error() string { return e.err.Error() }

func (e *OperationError) Unwrap() error { return e.err }

func (e *OperationError) LogAttrs() []slog.Attr {
	attrs := []slog.Attr{
		slog.String("backend", e.backend),
		slog.String("operation", e.operation),
		slog.String("error_class", e.class),
		slog.String("error", e.Error()),
	}
	if e.status != 0 {
		attrs = append(attrs, slog.Int("storage_status", e.status))
	}
	return attrs
}

func configurationError(backend string, err error) error {
	// Configuration getters report fixed validation messages.
	return &OperationError{backend: backend, operation: "configure storage", class: "invalid_configuration", err: err}
}

func providerError(ctx context.Context, backend, provider, operation string, err error, status int) error {
	failure := &OperationError{backend: backend, operation: operation}
	if cause := ctx.Err(); cause != nil {
		failure.class = logging.ErrorClass(cause, "storage_failure")
		failure.err = fmt.Errorf("%s: %w", operation, cause)
		return failure
	}

	failure.status = status
	switch status {
	case 0:
		failure.class = logging.ErrorClass(err, "storage_failure")
		failure.err = fmt.Errorf("%s failed", operation)
	case http.StatusNotFound:
		failure.class = "not_found"
		failure.err = fmt.Errorf("%s: %w", operation, ErrNotFound)
	case http.StatusPreconditionFailed:
		failure.class = "precondition_failed"
		failure.err = fmt.Errorf("%s: %w", operation, ErrAlreadyExists)
	default:
		failure.class = "storage_http_error"
		failure.err = fmt.Errorf("%s: %s returned HTTP %d", operation, provider, status)
		switch status {
		case http.StatusUnauthorized:
			failure.class = "authentication_failed"
		case http.StatusForbidden:
			failure.class = "permission_denied"
		case http.StatusRequestTimeout, http.StatusGatewayTimeout:
			failure.class = "timeout"
		case http.StatusTooManyRequests:
			failure.class = "rate_limited"
		}
	}
	return failure
}
