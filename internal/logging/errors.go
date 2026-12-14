// Package logging classifies errors for operational logs without exposing their text.
package logging

import (
	"archive/zip"
	"context"
	"encoding/xml"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"io/fs"
	"mime/multipart"
	"net"
	"net/http"
	"syscall"
)

// ErrorClass identifies known causes through wrappers without logging any paths,
// URLs, or text supplied by the caller, decoder, or remote service.
func ErrorClass(err error, fallback string) string {
	var jpegUnsupported jpeg.UnsupportedError
	var pngUnsupported png.UnsupportedError
	var jpegFormat jpeg.FormatError
	var pngFormat png.FormatError
	var xmlSyntax *xml.SyntaxError
	var maxBytes *http.MaxBytesError
	switch {
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, context.DeadlineExceeded):
		return "deadline_exceeded"
	case errors.Is(err, fs.ErrPermission):
		return "permission_denied"
	case errors.Is(err, fs.ErrNotExist):
		return "not_found"
	case errors.Is(err, fs.ErrClosed), errors.Is(err, io.ErrClosedPipe):
		return "closed"
	case errors.Is(err, syscall.ENOSPC):
		return "no_space"
	case errors.Is(err, syscall.EPIPE), errors.Is(err, syscall.ECONNRESET):
		return "connection_lost"
	case errors.Is(err, syscall.EIO):
		return "io_error"
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "truncated_input"
	case errors.Is(err, image.ErrFormat), errors.As(err, &jpegUnsupported), errors.As(err, &pngUnsupported):
		return "unsupported_image_format"
	case errors.As(err, &jpegFormat), errors.As(err, &pngFormat):
		return "invalid_image_data"
	case errors.Is(err, zip.ErrFormat), errors.Is(err, zip.ErrInsecurePath), errors.As(err, &xmlSyntax):
		return "invalid_archive"
	case errors.Is(err, zip.ErrChecksum):
		return "invalid_checksum"
	case errors.Is(err, http.ErrMissingFile):
		return "missing_file"
	case errors.Is(err, multipart.ErrMessageTooLarge), errors.As(err, &maxBytes):
		return "request_too_large"
	}
	if timeout, ok := errors.AsType[net.Error](err); ok && timeout.Timeout() {
		return "timeout"
	}
	return fallback
}
