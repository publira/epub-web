// Package storage manages private, temporary objects shared by EPUB workflows.
package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/transfermanager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go/logging"
	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/config"
)

const temporaryPrefix = "epub-web/tmp/"

type Kind string

const (
	Input    Kind = "inputs"
	Output   Kind = "outputs"
	Manifest Kind = "manifests"
)

var (
	ErrExpired       = errors.New("temporary object expired")
	ErrInvalidKey    = errors.New("invalid temporary object key")
	ErrNotFound      = errors.New("temporary object not found")
	ErrAlreadyExists = errors.New("temporary object already exists")
)

// Backend holds the storage operations used by direct upload sessions.
type Backend interface {
	Key(Kind, uuid.UUID, uuid.UUID, time.Time) (Key, error)
	PresignTTL() time.Duration
	ReadManifest(context.Context, Key) ([]byte, string, error)
	SaveManifest(context.Context, Key, string, []byte) error
	PresignPut(context.Context, Key, int64, string) (SignedRequest, error)
	Stat(context.Context, Key) (Object, error)
	OpenMatching(context.Context, Key, string) (io.ReadCloser, error)
	Write(context.Context, Key, WriteOptions, func(io.Writer) error) error
	PresignGet(context.Context, Key) (SignedRequest, error)
	Seal(context.Context, Key) error
	DeleteOutputs(context.Context, uuid.UUID, map[uuid.UUID]bool) error
}

// FromEnvironment returns nil, nil only when object storage is disabled.
func FromEnvironment(ctx context.Context) (Backend, error) {
	if config.GCSBucket() != "" {
		settings, err := config.GCS()
		if err != nil {
			return nil, err
		}
		store, err := newGCSStore(ctx, settings)
		if err != nil {
			return nil, err
		}
		return store, nil
	}
	settings, err := config.S3()
	if err != nil || settings.Bucket == "" {
		return nil, err
	}
	store, err := cachedS3Store(ctx, settings)
	if err != nil {
		return nil, err
	}
	return store, nil
}

type Store struct {
	bucket     string
	presignTTL time.Duration
	retention  time.Duration
	client     *s3.Client
	presigner  *s3.PresignClient
	uploader   *transfermanager.Client
}

// Reuse the S3 transport and the SDK's refreshable credentials per settings value.
var s3Stores sync.Map // map[config.S3Settings]*s3StoreLoad

type s3StoreLoad struct {
	ready chan struct{}
	store *Store
	err   error
}

func cachedS3Store(ctx context.Context, settings config.S3Settings) (*Store, error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		cached, ok := s3Stores.Load(settings)
		if !ok {
			load := &s3StoreLoad{ready: make(chan struct{})}
			cached, ok = s3Stores.LoadOrStore(settings, load)
			if !ok {
				load.store, load.err = newS3Store(ctx, settings)
				if load.err != nil {
					s3Stores.Delete(settings)
				}
				close(load.ready)
				return load.store, load.err
			}
		}
		load := cached.(*s3StoreLoad)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-load.ready:
			// A different request's timeout must not fail this request.
			if errors.Is(load.err, context.Canceled) || errors.Is(load.err, context.DeadlineExceeded) {
				continue
			}
			return load.store, load.err
		}
	}
}

func newS3Store(ctx context.Context, settings config.S3Settings) (*Store, error) {
	options := []func(*awsconfig.LoadOptions) error{awsconfig.WithLogger(logging.Nop{})}
	if settings.Region != "" {
		options = append(options, awsconfig.WithRegion(settings.Region))
	}
	if settings.AccessKeyID != "" {
		options = append(options, awsconfig.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider(settings.AccessKeyID, settings.SecretAccessKey, settings.SessionToken),
		))
	}
	cfg, err := awsconfig.LoadDefaultConfig(ctx, options...)
	if err != nil {
		return nil, storageError(ctx, "load AWS configuration", err)
	}
	if cfg.Region == "" {
		return nil, errors.New("set EPUB_WEB_S3_REGION or configure an AWS region")
	}
	if _, err := cfg.Credentials.Retrieve(ctx); err != nil {
		return nil, storageError(ctx, "resolve S3 credentials", err)
	}

	client := s3.NewFromConfig(cfg, func(o *s3.Options) {
		// The application controls the S3 endpoint even when the AWS profile
		// configures endpoints for other SDKs. Disable optional checksums for
		// compatibility with S3 providers that implement only some algorithms.
		o.BaseEndpoint = nil
		if settings.Endpoint != "" {
			o.BaseEndpoint = aws.String(settings.Endpoint)
		}
		o.UsePathStyle = settings.PathStyle
		o.ClientLogMode = 0
		o.DisableLogOutputChecksumValidationSkipped = true
		o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
		o.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	})
	return &Store{
		bucket:     settings.Bucket,
		presignTTL: settings.PresignTTL,
		retention:  settings.Retention,
		client:     client,
		presigner:  s3.NewPresignClient(client),
		uploader: transfermanager.New(client, func(o *transfermanager.Options) {
			o.Concurrency = 1
			o.FailTimeout = 5 * time.Second
			o.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
		}),
	}, nil
}

func (s *Store) Retention() time.Duration {
	return s.retention
}

func (s *Store) PresignTTL() time.Duration {
	return s.presignTTL
}

// Key identifies an object in a trusted project. It cannot be built from a raw
// storage path or a filename.
type Key struct {
	path      string
	kind      Kind
	expiresAt time.Time
}

// WithDeadline can shorten the deadline for a signed request without changing the object.
func (k Key) WithDeadline(deadline time.Time) Key {
	if deadline.Before(k.expiresAt) {
		k.expiresAt = deadline
	}
	return k
}

// Key derives an object key from server-assigned IDs and a project deadline.
// Callers must check project ownership and reuse its original deadline.
func (s *Store) Key(kind Kind, project, object uuid.UUID, expiresAt time.Time) (Key, error) {
	return deriveKey(kind, project, object, expiresAt, s.retention)
}

func deriveKey(kind Kind, project, object uuid.UUID, expiresAt time.Time, retention time.Duration) (Key, error) {
	switch kind {
	case Input, Output, Manifest:
	default:
		return Key{}, ErrInvalidKey
	}
	if project == uuid.Nil || object == uuid.Nil || expiresAt.IsZero() || time.Until(expiresAt) > retention {
		return Key{}, ErrInvalidKey
	}
	return Key{
		path:      temporaryPrefix + string(kind) + "/" + project.String() + "/" + object.String(),
		kind:      kind,
		expiresAt: expiresAt,
	}, nil
}

func (k Key) check() error {
	if k.path == "" {
		return ErrInvalidKey
	}
	if time.Until(k.expiresAt) <= 0 {
		return ErrExpired
	}
	return nil
}

func (k Key) checkUpload(size int64) error {
	if k.kind != Input {
		return ErrInvalidKey
	}
	if size <= 0 || size > 5<<30 {
		return errors.New("signed upload size must be between 1 byte and 5 GiB")
	}
	return k.check()
}

func (k Key) checkDownload() error {
	if k.kind != Input && k.kind != Output {
		return ErrInvalidKey
	}
	return k.check()
}

// SignedRequest contains a bearer URL and its required application-set
// headers. Browsers supply the signed Host and Content-Length themselves.
type SignedRequest struct {
	URL     string
	Headers http.Header
}

// PresignPut grants a create-only upload for one input with a known size.
// Deleting an input while a URL is still valid allows it to be created again.
func (s *Store) PresignPut(ctx context.Context, key Key, size int64, contentType string) (SignedRequest, error) {
	if err := key.checkUpload(size); err != nil {
		return SignedRequest{}, err
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	req, err := s.presigner.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket:        &s.bucket,
		Key:           &key.path,
		ContentLength: &size,
		ContentType:   &contentType,
		IfNoneMatch:   aws.String("*"),
		CacheControl:  aws.String("private, no-store"),
	}, s.presignOptions(key))
	signed, err := signedRequest(ctx, req, err)
	if err != nil {
		return SignedRequest{}, err
	}
	u, err := url.Parse(signed.URL)
	if err != nil {
		return SignedRequest{}, errors.New("invalid upload URL")
	}
	headers := strings.Split(u.Query().Get("X-Amz-SignedHeaders"), ";")
	if !slices.Contains(headers, "content-length") || !slices.Contains(headers, "if-none-match") {
		return SignedRequest{}, errors.New("upload URL lacks required ingress restrictions")
	}
	return signed, nil
}

// PresignGet grants a download for one input or output. Manifests are
// accessible only with server credentials.
func (s *Store) PresignGet(ctx context.Context, key Key) (SignedRequest, error) {
	if err := key.checkDownload(); err != nil {
		return SignedRequest{}, err
	}
	req, err := s.presigner.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: &s.bucket,
		Key:    &key.path,
	}, s.presignOptions(key))
	return signedRequest(ctx, req, err)
}

func (s *Store) presignOptions(key Key) func(*s3.PresignOptions) {
	return func(o *s3.PresignOptions) {
		o.Presigner = deadlineSigner{
			signer: v4.NewSigner(func(o *v4.SignerOptions) {
				o.DisableURIPathEscaping = true // S3 signs the path as serialized.
			}),
			ttl:      s.presignTTL,
			deadline: key.expiresAt,
		}
	}
}

type deadlineSigner struct {
	signer   *v4.Signer
	ttl      time.Duration
	deadline time.Time
}

// Cap the URL lifetime at signing time, after the SDK resolves credentials.
func (s deadlineSigner) PresignHTTP(ctx context.Context, credentials aws.Credentials, req *http.Request,
	payloadHash, service, region string, now time.Time, options ...func(*v4.SignerOptions),
) (string, http.Header, error) {
	seconds := int64(min(s.ttl, s.deadline.Sub(now)) / time.Second)
	if seconds < 1 {
		return "", nil, ErrExpired
	}
	query := req.URL.Query()
	query.Set("X-Amz-Expires", strconv.FormatInt(seconds, 10))
	req.URL.RawQuery = query.Encode()
	return s.signer.PresignHTTP(ctx, credentials, req, payloadHash, service, region, now, options...)
}

func signedRequest(ctx context.Context, req *v4.PresignedHTTPRequest, err error) (SignedRequest, error) {
	if errors.Is(err, ErrExpired) {
		return SignedRequest{}, ErrExpired
	}
	if err != nil {
		return SignedRequest{}, storageError(ctx, "sign temporary object URL", err)
	}
	req.SignedHeader.Del("Host")
	req.SignedHeader.Del("Content-Length")
	return SignedRequest{URL: req.URL, Headers: req.SignedHeader}, nil
}

type Object struct {
	Size        int64
	ContentType string
	Revision    string
}

func (s *Store) Stat(ctx context.Context, key Key) (Object, error) {
	if err := key.check(); err != nil {
		return Object{}, err
	}
	obj, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: &s.bucket, Key: &key.path})
	if err != nil {
		return Object{}, storageError(ctx, "stat temporary object", err)
	}
	return Object{Size: aws.ToInt64(obj.ContentLength), ContentType: aws.ToString(obj.ContentType), Revision: aws.ToString(obj.ETag)}, nil
}

// Open streams an object until ctx is canceled or the caller closes the body.
func (s *Store) Open(ctx context.Context, key Key) (io.ReadCloser, error) {
	return s.OpenMatching(ctx, key, "")
}

// OpenMatching conditionally reads the same revision previously confirmed.
func (s *Store) OpenMatching(ctx context.Context, key Key, etag string) (io.ReadCloser, error) {
	if err := key.check(); err != nil {
		return nil, err
	}
	input := &s3.GetObjectInput{Bucket: &s.bucket, Key: &key.path}
	if etag != "" {
		input.IfMatch = &etag
	}
	obj, err := s.client.GetObject(ctx, input)
	if err != nil {
		return nil, storageError(ctx, "open temporary object", err)
	}
	if etag != "" && aws.ToString(obj.ETag) != etag {
		_ = obj.Body.Close()
		return nil, ErrNotFound
	}
	return obj.Body, nil
}

// Delete also accepts expired keys so callers can request immediate cleanup.
func (s *Store) Delete(ctx context.Context, key Key) error {
	if key.path == "" {
		return ErrInvalidKey
	}
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &s.bucket, Key: &key.path})
	if err != nil {
		return storageError(ctx, "delete temporary object", err)
	}
	return nil
}

// Seal removes the bytes and metadata while keeping the key occupied. S3
// checks create-only writes at commit, including PUTs already in flight.
func (s *Store) Seal(ctx context.Context, key Key) error {
	if key.path == "" || (key.kind != Input && key.kind != Output) {
		return ErrInvalidKey
	}
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: &s.bucket, Key: &key.path, ContentLength: aws.Int64(0),
		CacheControl: aws.String("private, no-store"),
	})
	if err != nil {
		return storageError(ctx, "clear temporary object", err)
	}
	return nil
}

// DeleteOutputs removes published objects, including outputs made by earlier
// versions. In-flight and ambiguous writes keep their keys sealed separately.
func (s *Store) DeleteOutputs(ctx context.Context, project uuid.UUID, keep map[uuid.UUID]bool) error {
	if project == uuid.Nil {
		return ErrInvalidKey
	}
	prefix := temporaryPrefix + string(Output) + "/" + project.String() + "/"
	pages := s3.NewListObjectsV2Paginator(s.client, &s3.ListObjectsV2Input{
		Bucket: &s.bucket, Prefix: &prefix,
	})
	var objects []types.ObjectIdentifier
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			return storageError(ctx, "list temporary outputs", err)
		}
		for _, object := range page.Contents {
			name, ok := strings.CutPrefix(aws.ToString(object.Key), prefix)
			id, err := uuid.Parse(name)
			if !ok || err != nil || name != id.String() {
				continue
			}
			if _, retained := keep[id]; !retained {
				objects = append(objects, types.ObjectIdentifier{Key: object.Key})
			}
		}
	}
	for batch := range slices.Chunk(objects, 1000) {
		deleted, err := s.client.DeleteObjects(ctx, &s3.DeleteObjectsInput{
			Bucket: &s.bucket, Delete: &types.Delete{Objects: batch, Quiet: aws.Bool(true)},
		})
		if err != nil {
			return storageError(ctx, "delete temporary outputs", err)
		}
		if len(deleted.Errors) > 0 {
			return errors.New("could not delete all temporary outputs")
		}
	}
	return nil
}

// SDK errors can contain provider-supplied text or request details. Keep only
// cancellation and HTTP status information at the application boundary.
func storageError(ctx context.Context, operation string, err error) error {
	if ctx.Err() != nil {
		return fmt.Errorf("%s: %w", operation, ctx.Err())
	}
	var response interface{ HTTPStatusCode() int }
	if errors.As(err, &response) {
		switch status := response.HTTPStatusCode(); status {
		case http.StatusNotFound:
			return fmt.Errorf("%s: %w", operation, ErrNotFound)
		case http.StatusPreconditionFailed:
			return fmt.Errorf("%s: %w", operation, ErrAlreadyExists)
		default:
			return fmt.Errorf("%s: S3 returned HTTP %d", operation, status)
		}
	}
	return fmt.Errorf("%s failed", operation)
}
