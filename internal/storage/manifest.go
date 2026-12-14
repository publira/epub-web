package storage

import (
	"bytes"
	"context"
	"errors"
	"io"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// MaxManifestBytes leaves room for a full draft, escaped file names, and
// project tombstones in the same session ledger.
const MaxManifestBytes = 2 << 20

var ErrManifestConflict = errors.New("temporary manifest changed")

// ReadManifest returns a bounded snapshot and the revision for a conditional
// write.
func (s *Store) ReadManifest(ctx context.Context, key Key) ([]byte, string, error) {
	if key.kind != Manifest {
		return nil, "", ErrInvalidKey
	}
	if err := key.check(); err != nil {
		return nil, "", err
	}
	obj, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: &s.bucket, Key: &key.path})
	if err != nil {
		return nil, "", storageError(ctx, "read temporary manifest", err)
	}
	return readManifest(obj.Body, aws.ToString(obj.ETag))
}

func readManifest(body io.ReadCloser, revision string) ([]byte, string, error) {
	defer func() { _ = body.Close() }()
	data, err := io.ReadAll(io.LimitReader(body, MaxManifestBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) > MaxManifestBytes || revision == "" {
		return nil, "", errors.New("invalid temporary manifest")
	}
	return data, revision, nil
}

func (s *Store) SaveManifest(ctx context.Context, key Key, revision string, data []byte) error {
	if key.kind != Manifest {
		return ErrInvalidKey
	}
	if err := key.check(); err != nil {
		return err
	}
	if len(data) > MaxManifestBytes {
		return ErrObjectTooLarge
	}
	input := &s3.PutObjectInput{
		Bucket: &s.bucket, Key: &key.path, Body: bytes.NewReader(data),
		ContentType: aws.String("application/json"), CacheControl: aws.String("private, no-store"),
	}
	if revision == "" {
		input.IfNoneMatch = aws.String("*")
	} else {
		input.IfMatch = &revision
	}
	_, err := s.client.PutObject(ctx, input)
	if err == nil {
		return nil
	}
	var response interface{ HTTPStatusCode() int }
	if errors.As(err, &response) && (response.HTTPStatusCode() == 412 || response.HTTPStatusCode() == 409) {
		return ErrManifestConflict
	}
	return storageError(ctx, "save temporary manifest", err)
}
