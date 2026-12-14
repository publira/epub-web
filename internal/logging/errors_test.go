package logging

import (
	"context"
	"errors"
	"fmt"
	"image/png"
	"io/fs"
	"testing"
)

func TestErrorClassOmitsSensitiveDetails(t *testing.T) {
	const secret = "https://storage.example/private-title.epub?signature=session-secret"
	for _, tt := range []struct {
		err  error
		want string
	}{
		{fmt.Errorf("%s: %w", secret, context.DeadlineExceeded), "deadline_exceeded"},
		{&fs.PathError{Op: "open", Path: secret, Err: fs.ErrPermission}, "permission_denied"},
		{png.FormatError(secret), "invalid_image_data"},
		{errors.New(secret), "unknown_failure"},
	} {
		if got := ErrorClass(tt.err, "unknown_failure"); got != tt.want {
			t.Errorf("ErrorClass(%T) = %q, want %q", tt.err, got, tt.want)
		}
	}
}
