package storage

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
	"uuid"

	"cloud.google.com/go/auth/credentials"
	gcs "cloud.google.com/go/storage"
	"github.com/publira/epub-web/internal/config"
	"golang.org/x/sync/errgroup"
	"google.golang.org/api/googleapi"
	"google.golang.org/api/iamcredentials/v1"
	"google.golang.org/api/iterator"
	"google.golang.org/api/option"
)

const privateNoStore = "private, no-store"

// Cloud Storage deletes one object per request. A session can publish about a
// thousand outputs, which must be removed well within the management deadline.
const gcsDeleteConcurrency = 16

type gcsStore struct {
	bucket   *gcs.BucketHandle
	signer   *iamcredentials.Service
	settings config.GCSSettings
}

// Reuse the clients and ADC token cache across requests and retry failed initialization.
var gcsClients struct {
	sync.Mutex
	storage *gcs.Client
	signer  *iamcredentials.Service
}

func newGCSStore(ctx context.Context, settings config.GCSSettings) (*gcsStore, error) {
	gcsClients.Lock()
	defer gcsClients.Unlock()
	if gcsClients.storage == nil {
		creds, err := credentials.DetectDefault(&credentials.DetectOptions{
			Scopes: []string{"https://www.googleapis.com/auth/cloud-platform"},
		})
		if err != nil {
			return nil, gcsError(ctx, "load Google application default credentials", err)
		}
		auth := option.WithAuthCredentials(creds)
		clientContext := context.WithoutCancel(ctx)
		signer, err := iamcredentials.NewService(clientContext, auth)
		if err != nil {
			return nil, gcsError(ctx, "initialize IAM Credentials client", err)
		}
		// XML reads let us request the stored bytes without decompressive transcoding.
		client, err := gcs.NewClient(clientContext, auth, gcs.WithXMLReads(), gcs.WithDisabledClientMetrics())
		if err != nil {
			return nil, gcsError(ctx, "initialize Cloud Storage client", err)
		}
		gcsClients.storage, gcsClients.signer = client, signer
	}
	return &gcsStore{bucket: gcsClients.storage.Bucket(settings.Bucket), signer: gcsClients.signer, settings: settings}, nil
}

func (s *gcsStore) Key(kind Kind, project, object uuid.UUID, expiresAt time.Time) (Key, error) {
	return deriveKey(kind, project, object, expiresAt, s.settings.Retention)
}

func (s *gcsStore) PresignTTL() time.Duration {
	return s.settings.PresignTTL
}

func (s *gcsStore) PresignPut(ctx context.Context, key Key, size int64, contentType string) (SignedRequest, error) {
	if err := key.checkUpload(size); err != nil {
		return SignedRequest{}, err
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	length := strconv.FormatInt(size, 10)
	headers := make(http.Header)
	headers.Set("Cache-Control", privateNoStore)
	headers.Set("Content-Type", contentType)
	headers.Set("X-Goog-Content-Length-Range", length+","+length)
	headers.Set("X-Goog-If-Generation-Match", "0")
	return s.presign(ctx, key, http.MethodPut, headers)
}

func (s *gcsStore) PresignGet(ctx context.Context, key Key) (SignedRequest, error) {
	if err := key.checkDownload(); err != nil {
		return SignedRequest{}, err
	}
	// Sign the live object so a sealed or deleted key immediately loses its original bytes.
	return s.presign(ctx, key, http.MethodGet, nil)
}

func (s *gcsStore) presign(ctx context.Context, key Key, method string, headers http.Header) (SignedRequest, error) {
	now := time.Now()
	// The SDK rounds down both its clock and the elapsed seconds separately.
	// Use the end of the TTL's last second so a one-second TTL can stay positive.
	ttlEnd := now.Truncate(time.Second).Add(s.settings.PresignTTL + time.Second - time.Nanosecond)
	expires := key.expiresAt
	if ttlEnd.Before(expires) {
		expires = ttlEnd
	}
	if expires.Sub(now) < time.Second {
		return SignedRequest{}, ErrExpired
	}
	options := &gcs.SignedURLOptions{
		GoogleAccessID: s.settings.SignerEmail,
		Method:         method,
		Expires:        expires,
		Scheme:         gcs.SigningSchemeV4,
		SignBytes: func(data []byte) ([]byte, error) {
			name := "projects/-/serviceAccounts/" + s.settings.SignerEmail
			signed, err := s.signer.Projects.ServiceAccounts.SignBlob(name, &iamcredentials.SignBlobRequest{
				Payload: base64.StdEncoding.EncodeToString(data),
			}).Context(ctx).Do()
			if err != nil {
				return nil, err
			}
			signature, err := base64.StdEncoding.DecodeString(signed.SignedBlob)
			if err == nil && len(signature) == 0 {
				err = errors.New("empty IAM signature")
			}
			return signature, err
		},
	}
	for name, values := range headers {
		options.Headers = append(options.Headers, name+":"+values[0])
	}
	url, err := gcs.SignedURL(s.settings.Bucket, key.path, options)
	if err != nil {
		return SignedRequest{}, gcsError(ctx, "sign temporary object URL", err)
	}
	return SignedRequest{URL: url, Headers: headers}, nil
}

func (s *gcsStore) Stat(ctx context.Context, key Key) (Object, error) {
	if err := key.check(); err != nil {
		return Object{}, err
	}
	attrs, err := s.bucket.Object(key.path).Attrs(ctx)
	if err != nil {
		return Object{}, gcsError(ctx, "stat temporary object", err)
	}
	return Object{Size: attrs.Size, ContentType: attrs.ContentType, Revision: gcsRevision(attrs.Generation)}, nil
}

func (s *gcsStore) OpenMatching(ctx context.Context, key Key, revision string) (io.ReadCloser, error) {
	if err := key.check(); err != nil {
		return nil, err
	}
	object := s.bucket.Object(key.path).ReadCompressed(true)
	if revision != "" {
		generation, err := gcsGeneration(revision)
		if err != nil {
			return nil, err
		}
		object = object.If(gcs.Conditions{GenerationMatch: generation})
	}
	body, err := object.NewReader(ctx)
	if gcsStatus(err) == http.StatusPreconditionFailed {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, gcsError(ctx, "open temporary object", err)
	}
	return body, nil
}

func (s *gcsStore) ReadManifest(ctx context.Context, key Key) ([]byte, string, error) {
	if key.kind != Manifest {
		return nil, "", ErrInvalidKey
	}
	if err := key.check(); err != nil {
		return nil, "", err
	}
	body, err := s.bucket.Object(key.path).NewReader(ctx)
	if err != nil {
		return nil, "", gcsError(ctx, "read temporary manifest", err)
	}
	return readManifest(body, gcsRevision(body.Attrs.Generation))
}

func (s *gcsStore) SaveManifest(ctx context.Context, key Key, revision string, data []byte) error {
	if key.kind != Manifest {
		return ErrInvalidKey
	}
	if err := key.check(); err != nil {
		return err
	}
	if len(data) > MaxManifestBytes {
		return ErrObjectTooLarge
	}
	condition := gcs.Conditions{DoesNotExist: true}
	if revision != "" {
		generation, err := gcsGeneration(revision)
		if err != nil {
			return err
		}
		condition = gcs.Conditions{GenerationMatch: generation}
	}
	err := writeGCS(ctx, s.bucket.Object(key.path).If(condition), WriteOptions{ContentType: "application/json"}, bytes.NewReader(data))
	switch gcsStatus(err) {
	case http.StatusConflict, http.StatusPreconditionFailed:
		return ErrManifestConflict
	}
	return gcsError(ctx, "save temporary manifest", err)
}

func gcsGeneration(revision string) (int64, error) {
	generation, err := strconv.ParseInt(revision, 10, 64)
	if err != nil || generation <= 0 {
		return 0, errors.New("invalid Cloud Storage generation")
	}
	return generation, nil
}

func gcsRevision(generation int64) string {
	if generation <= 0 {
		return ""
	}
	return strconv.FormatInt(generation, 10)
}

func (s *gcsStore) Write(ctx context.Context, key Key, options WriteOptions, produce func(io.Writer) error) error {
	return writeTemporary(ctx, key, options, produce, func(body io.Reader, _ int64) error {
		object := s.bucket.Object(key.path).If(gcs.Conditions{DoesNotExist: true})
		return gcsError(ctx, "write temporary object", writeGCS(ctx, object, options, body))
	})
}

func writeGCS(ctx context.Context, object *gcs.ObjectHandle, options WriteOptions, body io.Reader) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	writer := object.NewWriter(ctx)
	// Apply the precondition on the upload itself in one request and bound memory per writer.
	writer.ChunkSize = 0
	writer.CacheControl = privateNoStore
	writer.ContentType = options.ContentType
	writer.ContentDisposition = options.ContentDisposition
	if body != nil {
		if _, err := io.Copy(writer, body); err != nil {
			cancel()
			_ = writer.Close()
			return err
		}
	}
	return writer.Close()
}

func (s *gcsStore) Seal(ctx context.Context, key Key) error {
	if key.path == "" || (key.kind != Input && key.kind != Output) {
		return ErrInvalidKey
	}
	// Replace the original data atomically while keeping the create-only key occupied.
	err := writeGCS(ctx, s.bucket.Object(key.path), WriteOptions{}, nil)
	return gcsError(ctx, "clear temporary object", err)
}

func (s *gcsStore) DeleteOutputs(ctx context.Context, project uuid.UUID, keep map[uuid.UUID]bool) error {
	if project == uuid.Nil() {
		return ErrInvalidKey
	}
	prefix := temporaryPrefix + string(Output) + "/" + project.String() + "/"
	// The first failed delete cancels the others and the listing.
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(gcsDeleteConcurrency)
	objects := s.bucket.Objects(groupCtx, &gcs.Query{Prefix: prefix})
	for {
		object, err := objects.Next()
		if errors.Is(err, iterator.Done) {
			return group.Wait()
		}
		if err != nil {
			if deleteErr := group.Wait(); deleteErr != nil {
				return deleteErr
			}
			return gcsError(ctx, "list temporary outputs", err)
		}
		name, ok := strings.CutPrefix(object.Name, prefix)
		id, err := uuid.Parse(name)
		if !ok || err != nil || name != id.String() {
			continue
		}
		if _, retained := keep[id]; retained {
			continue
		}
		group.Go(func() error {
			err := s.bucket.Object(object.Name).Delete(groupCtx)
			if errors.Is(err, gcs.ErrObjectNotExist) {
				return nil
			}
			return gcsError(ctx, "delete temporary output", err)
		})
	}
}

func gcsStatus(err error) int {
	var response *googleapi.Error
	if errors.As(err, &response) {
		return response.Code
	}
	return 0
}

func gcsError(ctx context.Context, operation string, err error) error {
	if err == nil {
		return nil
	}
	status := gcsStatus(err)
	if errors.Is(err, gcs.ErrObjectNotExist) {
		status = http.StatusNotFound
	}
	return providerError(ctx, "gcs", "Cloud Storage", operation, err, status)
}
