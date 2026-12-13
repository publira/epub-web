package storage

import (
	"bytes"
	"context"
	"errors"
	"io"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

const MaxManifestBytes = 512 << 10

var ErrManifestConflict = errors.New("temporary manifest changed")

// ReadManifest returns a bounded snapshot and the revision for a conditional
// write. The provider must implement atomic If-Match and If-None-Match writes.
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
	defer func() { _ = obj.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(obj.Body, MaxManifestBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) > MaxManifestBytes || aws.ToString(obj.ETag) == "" {
		return nil, "", errors.New("invalid temporary manifest")
	}
	return data, *obj.ETag, nil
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
