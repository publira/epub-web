package storage

import (
	"context"
	"errors"
	"io"
	"os"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/s3/transfermanager"
)

var ErrObjectTooLarge = errors.New("temporary object exceeds the write limit")

type WriteOptions struct {
	ContentType        string
	ContentDisposition string
	MaxBytes           int64 // Zero means unlimited.
}

// Write generates a complete output or manifest in a private temporary file
// before publishing it. The destination key must be unused.
func (s *Store) Write(ctx context.Context, key Key, options WriteOptions, produce func(io.Writer) error) error {
	return writeTemporary(ctx, key, options, produce, func(body io.Reader, size int64) error {
		input := &transfermanager.UploadObjectInput{
			Bucket:        &s.bucket,
			Key:           &key.path,
			Body:          body,
			ContentLength: &size,
			IfNoneMatch:   aws.String("*"),
			CacheControl:  aws.String("private, no-store"),
		}
		if options.ContentType != "" {
			input.ContentType = &options.ContentType
		}
		if options.ContentDisposition != "" {
			input.ContentDisposition = &options.ContentDisposition
		}
		if _, err := s.uploader.UploadObject(ctx, input); err != nil {
			return storageError(ctx, "write temporary object", err)
		}
		return nil
	})
}

func writeTemporary(ctx context.Context, key Key, options WriteOptions, produce func(io.Writer) error,
	publish func(io.Reader, int64) error,
) error {
	if key.kind != Output && key.kind != Manifest {
		return ErrInvalidKey
	}
	if err := key.check(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if options.MaxBytes < 0 {
		return errors.New("temporary object write limit cannot be negative")
	}
	file, err := os.CreateTemp("", "epub-web-*")
	if err != nil {
		return err
	}
	defer func() {
		_ = file.Close()
		_ = os.Remove(file.Name())
	}()

	writer := spoolWriter{ctx: ctx, file: file, limit: options.MaxBytes}
	if err := produce(&writer); err != nil {
		return err
	}
	if writer.err != nil {
		return writer.err
	}
	if err := key.check(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return publish(io.NewSectionReader(file, 0, writer.size), writer.size)
}

type spoolWriter struct {
	ctx   context.Context
	file  *os.File
	limit int64
	size  int64
	err   error
}

func (w *spoolWriter) Write(p []byte) (int, error) {
	if w.err != nil {
		return 0, w.err
	}
	if err := w.ctx.Err(); err != nil {
		w.err = err
		return 0, err
	}
	if w.limit > 0 && int64(len(p)) > w.limit-w.size {
		w.err = ErrObjectTooLarge
		return 0, w.err
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	w.err = err
	return n, err
}
