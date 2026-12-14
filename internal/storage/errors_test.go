package storage

import (
	"context"
	"errors"
	"net/http"
	"testing"

	smithyhttp "github.com/aws/smithy-go/transport/http"
	"google.golang.org/api/googleapi"
)

func TestProviderErrorLogAttrs(t *testing.T) {
	const operation = "stat temporary object"
	const secret = "https://storage.example/private-title.epub?signature=session-secret"
	for _, tt := range []struct {
		backend string
		wrap    func(context.Context, string, error) error
		raw     error
		message string
	}{
		{"s3", storageError, &smithyhttp.ResponseError{
			Response: &smithyhttp.Response{Response: &http.Response{StatusCode: http.StatusForbidden}},
			Err:      errors.New(secret),
		}, operation + ": S3 returned HTTP 403"},
		{"gcs", gcsError, &googleapi.Error{Code: http.StatusForbidden, Message: secret}, operation + ": Cloud Storage returned HTTP 403"},
	} {
		t.Run(tt.backend, func(t *testing.T) {
			failure, ok := errors.AsType[*OperationError](tt.wrap(t.Context(), operation, tt.raw))
			if !ok || errors.Is(failure, tt.raw) {
				t.Fatal("provider error was not scrubbed")
			}
			attrs := make(map[string]string)
			for _, attr := range failure.LogAttrs() {
				attrs[attr.Key] = attr.Value.String()
			}
			if attrs["backend"] != tt.backend || attrs["operation"] != operation || attrs["error_class"] != "permission_denied" ||
				attrs["storage_status"] != "403" || attrs["error"] != tt.message {
				t.Fatalf("unexpected storage log attributes: %v", attrs)
			}
		})
	}
}
