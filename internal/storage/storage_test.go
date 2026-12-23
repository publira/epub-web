package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"uuid"

	"github.com/aws/aws-sdk-go-v2/service/s3"
)

const (
	testOutputParts = 18
	testBucket      = "temporary-books"
	testAccessKey   = "storage-test-key"
	testSecret      = "storage-test-secret"
)

func setStorageEnvironment(t *testing.T, endpoint string) {
	t.Helper()
	t.Setenv("EPUB_WEB_GCS_BUCKET", "")
	t.Setenv("EPUB_WEB_S3_BUCKET", testBucket)
	t.Setenv("EPUB_WEB_S3_ENDPOINT", endpoint)
	t.Setenv("EPUB_WEB_S3_REGION", "us-east-1")
	t.Setenv("EPUB_WEB_S3_ACCESS_KEY_ID", testAccessKey)
	t.Setenv("EPUB_WEB_S3_SECRET_ACCESS_KEY", testSecret)
	t.Setenv("EPUB_WEB_S3_SESSION_TOKEN", "")
	t.Setenv("EPUB_WEB_S3_PATH_STYLE", "true")
	t.Setenv("EPUB_WEB_S3_PRESIGN_TTL", "")
	t.Setenv("EPUB_WEB_S3_RETENTION", "")
}

func newStore(t *testing.T) *Store {
	t.Helper()
	backend, err := FromEnvironment(t.Context())
	store, _ := backend.(*Store)
	if err != nil || store == nil {
		t.Fatalf("FromEnvironment() = %v, %v", store != nil, err)
	}
	return store
}

func newKey(t *testing.T, store *Store, kind Kind) Key {
	t.Helper()
	key, err := store.Key(kind, uuid.NewV4(), uuid.NewV4(), time.Now().Add(store.retention))
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func parseSignedURL(t *testing.T, grant SignedRequest) *url.URL {
	t.Helper()
	u, err := url.Parse(grant.URL)
	if err != nil {
		t.Fatal("could not parse signed URL")
	}
	return u
}

func TestS3StoreReusesClientForMatchingSettings(t *testing.T) {
	setStorageEnvironment(t, "https://s3.example.com")
	first := newStore(t)
	if second := newStore(t); second != first {
		t.Fatal("matching S3 settings created a second store")
	}

	t.Setenv("EPUB_WEB_S3_BUCKET", "another-bucket")
	if other := newStore(t); other.client == first.client || other.bucket != "another-bucket" {
		t.Fatal("different S3 settings reused the previous store")
	}
	t.Setenv("EPUB_WEB_S3_BUCKET", testBucket)
	if original := newStore(t); original != first {
		t.Fatal("the original settings no longer reuse their store")
	}
}

func TestCachedS3StoreRefreshesCredentials(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		call := requests.Add(1)
		expires := time.Now().Add(time.Hour)
		if call == 1 {
			expires = time.Now().Add(-time.Hour)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"AccessKeyId":"refresh-key-%d","SecretAccessKey":"test-secret","Token":"test-token","Expiration":%q}`, call, expires.UTC().Format(time.RFC3339))
	}))
	defer server.Close()
	setStorageEnvironment(t, server.URL)
	setAWSCredentialEnvironment(t)
	t.Setenv("EPUB_WEB_S3_ACCESS_KEY_ID", "")
	t.Setenv("EPUB_WEB_S3_SECRET_ACCESS_KEY", "")
	t.Setenv("AWS_CONTAINER_CREDENTIALS_FULL_URI", server.URL)

	first := newStore(t)
	second := newStore(t)
	if second != first || requests.Load() != 1 {
		t.Fatal("matching S3 settings reloaded credentials when retrieving the store")
	}
	grant, err := second.PresignGet(t.Context(), newKey(t, second, Output))
	if err != nil {
		t.Fatal(err)
	}
	credential := parseSignedURL(t, grant).Query().Get("X-Amz-Credential")
	if requests.Load() != 2 || !strings.HasPrefix(credential, "refresh-key-2/") {
		t.Fatal("the cached store did not refresh expired signing credentials")
	}
}

func TestPresign(t *testing.T) {
	setStorageEnvironment(t, "https://example.r2.cloudflarestorage.com")
	t.Setenv("EPUB_WEB_S3_REGION", "auto")
	t.Setenv("EPUB_WEB_S3_PRESIGN_TTL", "3m")
	t.Setenv("EPUB_WEB_S3_RETENTION", "48h")
	store := newStore(t)
	if store.retention != 48*time.Hour {
		t.Fatal("retention setting was ignored")
	}

	input := newKey(t, store, Input)
	put, err := store.PresignPut(t.Context(), input, 42, "image/png")
	if err != nil {
		t.Fatal(err)
	}
	signedURL := parseSignedURL(t, put)
	q := signedURL.Query()
	if signedURL.Host != "example.r2.cloudflarestorage.com" ||
		!strings.HasPrefix(signedURL.Path, "/"+testBucket+"/epub-web/tmp/inputs/") ||
		q.Get("X-Amz-Expires") != "180" ||
		!strings.Contains(q.Get("X-Amz-Credential"), "/auto/s3/") ||
		q.Get("X-Amz-Signature") == "" || strings.Contains(put.URL, testSecret) {
		t.Fatal("PUT URL has incorrect signing or scope")
	}
	if !strings.Contains(q.Get("X-Amz-SignedHeaders"), "content-length") ||
		put.Headers.Get("Content-Type") != "image/png" || put.Headers.Get("If-None-Match") != "*" ||
		put.Headers.Get("Host") != "" || put.Headers.Get("Content-Length") != "" {
		t.Fatal("PUT URL did not bind the size and required browser headers")
	}

	output := newKey(t, store, Output)
	output.expiresAt = time.Now().Add(90 * time.Second)
	get, err := store.PresignGet(t.Context(), output)
	if err != nil {
		t.Fatal(err)
	}
	signedURL = parseSignedURL(t, get)
	q = signedURL.Query()
	seconds, err := strconv.Atoi(q.Get("X-Amz-Expires"))
	signedAt, dateErr := time.Parse("20060102T150405Z", q.Get("X-Amz-Date"))
	if err != nil || dateErr != nil || seconds < 1 || signedAt.Add(time.Duration(seconds)*time.Second).After(output.expiresAt) ||
		!strings.HasPrefix(signedURL.Path, "/"+testBucket+"/epub-web/tmp/outputs/") {
		t.Fatal("GET URL exceeded the project deadline or escaped its prefix")
	}
	if _, err := store.PresignPut(t.Context(), output, 42, ""); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("presigning output PUT: %v", err)
	}
	if _, err := store.PresignGet(t.Context(), newKey(t, store, Manifest)); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("presigning manifest GET: %v", err)
	}
}

func setAWSCredentialEnvironment(t *testing.T) {
	t.Helper()
	for _, name := range []string{
		"AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN",
		"AWS_DEFAULT_REGION", "AWS_PROFILE", "AWS_DEFAULT_PROFILE",
		"AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
		"AWS_CONTAINER_AUTHORIZATION_TOKEN", "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
		"AWS_WEB_IDENTITY_TOKEN_FILE",
	} {
		t.Setenv(name, "")
	}
	t.Setenv("AWS_REGION", "us-west-2")
	t.Setenv("AWS_CONFIG_FILE", t.TempDir()+"/config")
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", t.TempDir()+"/credentials")
	t.Setenv("AWS_EC2_METADATA_DISABLED", "true")
}

func TestStorageConfigurationAndCredentialChain(t *testing.T) {
	t.Setenv("EPUB_WEB_GCS_BUCKET", "")
	for _, name := range []string{
		"EPUB_WEB_S3_BUCKET", "EPUB_WEB_S3_ENDPOINT", "EPUB_WEB_S3_REGION",
		"EPUB_WEB_S3_ACCESS_KEY_ID", "EPUB_WEB_S3_SECRET_ACCESS_KEY", "EPUB_WEB_S3_SESSION_TOKEN",
		"EPUB_WEB_S3_PATH_STYLE", "EPUB_WEB_S3_PRESIGN_TTL", "EPUB_WEB_S3_RETENTION",
	} {
		t.Setenv(name, "")
	}
	setAWSCredentialEnvironment(t)
	t.Setenv("AWS_ACCESS_KEY_ID", testAccessKey)
	t.Setenv("AWS_SECRET_ACCESS_KEY", testSecret)
	t.Setenv("AWS_SESSION_TOKEN", "test-session")

	if store, err := FromEnvironment(t.Context()); store != nil || err != nil {
		t.Fatal("AWS credentials alone enabled storage")
	}
	t.Setenv("EPUB_WEB_S3_PATH_STYLE", "true")
	if store, err := FromEnvironment(t.Context()); store != nil || err == nil {
		t.Fatal("partial storage settings fell back to disabled mode")
	}
	t.Setenv("EPUB_WEB_S3_PATH_STYLE", "false")
	bucket := testBucket + "-" + uuid.NewV4().String()
	t.Setenv("EPUB_WEB_S3_BUCKET", bucket)
	t.Setenv("AWS_ACCESS_KEY_ID", "")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "")
	if store, err := FromEnvironment(t.Context()); store != nil || err == nil {
		t.Fatal("unavailable credentials fell back to disabled mode")
	}

	t.Setenv("AWS_ACCESS_KEY_ID", testAccessKey)
	t.Setenv("AWS_SECRET_ACCESS_KEY", testSecret)
	store := newStore(t)
	grant, err := store.PresignGet(t.Context(), newKey(t, store, Output))
	if err != nil {
		t.Fatal(err)
	}
	u := parseSignedURL(t, grant)
	if !strings.HasPrefix(u.Host, bucket+".") ||
		!strings.Contains(u.Query().Get("X-Amz-Credential"), testAccessKey+"/") ||
		u.Query().Get("X-Amz-Security-Token") != "test-session" ||
		u.Query().Get("X-Amz-Expires") != "900" {
		t.Fatal("GET did not use AWS addressing, credentials, or the default expiration")
	}
}

// revisionBackends lists what the shared OpenMatching tests run against.
var revisionBackends = []struct {
	name     string
	header   string
	revision string
	store    func(t *testing.T, endpoint string) Backend
}{
	{"s3", "If-Match", `"confirmed"`, func(t *testing.T, endpoint string) Backend {
		setStorageEnvironment(t, endpoint)
		return newStore(t)
	}},
	{"gcs", "X-Goog-If-Generation-Match", "17", func(t *testing.T, endpoint string) Backend {
		return newGCSTestStore(t, endpoint)
	}},
}

func TestBackendsReportFailedRevisionMatchAsNotFound(t *testing.T) {
	for _, tt := range revisionBackends {
		t.Run(tt.name, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if r.Method != http.MethodGet || r.Header.Get(tt.header) != tt.revision {
					t.Errorf("%s request did not require the confirmed revision", r.Method)
				}
				w.WriteHeader(http.StatusPreconditionFailed)
			}))
			defer server.Close()
			key, err := deriveKey(Input, uuid.NewV4(), uuid.NewV4(), time.Now().Add(time.Minute), time.Hour)
			if err != nil {
				t.Fatal(err)
			}
			body, err := tt.store(t, server.URL).OpenMatching(t.Context(), key, tt.revision)
			if body != nil {
				_ = body.Close()
			}
			if !errors.Is(err, ErrNotFound) || errors.Is(err, ErrAlreadyExists) {
				t.Fatalf("OpenMatching with a stale revision: %v", err)
			}
			if requests.Load() != 1 {
				t.Fatalf("sent %d requests, want 1", requests.Load())
			}
		})
	}
}

func TestBackendsOpenLiveObjectWithoutRevision(t *testing.T) {
	const content = "extracted image"
	for _, tt := range revisionBackends {
		t.Run(tt.name, func(t *testing.T) {
			key, err := deriveKey(Output, uuid.NewV4(), uuid.NewV4(), time.Now().Add(time.Minute), time.Hour)
			if err != nil {
				t.Fatal(err)
			}
			exists := true
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || !strings.HasSuffix(r.URL.Path, key.path) {
					t.Errorf("unexpected storage operation %s %s", r.Method, r.URL.Path)
				}
				if values := r.Header.Values(tt.header); len(values) != 0 {
					t.Errorf("read without a revision sent %s: %q", tt.header, values)
				}
				if !exists {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				w.Header().Set("ETag", `"live"`)
				w.Header().Set("X-Goog-Generation", "18")
				_, _ = io.WriteString(w, content)
			}))
			defer server.Close()
			store := tt.store(t, server.URL)
			body, err := store.OpenMatching(t.Context(), key, "")
			if err != nil {
				t.Fatalf("OpenMatching without a revision: %v", err)
			}
			data, err := io.ReadAll(body)
			_ = body.Close()
			if err != nil || string(data) != content {
				t.Fatalf("OpenMatching without a revision returned %q, %v", data, err)
			}

			exists = false
			body, err = store.OpenMatching(t.Context(), key, "")
			if body != nil {
				_ = body.Close()
			}
			if !errors.Is(err, ErrNotFound) {
				t.Fatalf("OpenMatching on a missing object: %v", err)
			}
		})
	}
}

func TestExpiredObjectsAreRejectedBeforeContactingStorage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("unexpected storage request for expired object")
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	setStorageEnvironment(t, server.URL)
	store := newStore(t)
	tooLate := time.Now().Add(store.retention + time.Hour)
	if _, err := store.Key(Output, uuid.NewV4(), uuid.NewV4(), tooLate); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("allowing a project deadline beyond retention: %v", err)
	}

	key, err := store.Key(Output, uuid.NewV4(), uuid.NewV4(), time.Now().Add(-time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Stat(t.Context(), key); !errors.Is(err, ErrExpired) {
		t.Fatalf("Stat on expired object: %v", err)
	}
	if r, err := store.OpenMatching(t.Context(), key, "revision"); !errors.Is(err, ErrExpired) {
		if r != nil {
			_ = r.Close()
		}
		t.Fatalf("OpenMatching on expired object: %v", err)
	}
	if _, err := store.PresignGet(t.Context(), key); !errors.Is(err, ErrExpired) {
		t.Fatalf("PresignGet on expired object: %v", err)
	}
	if err := store.Write(t.Context(), key, WriteOptions{}, func(io.Writer) error {
		t.Error("expired write started generation")
		return nil
	}); !errors.Is(err, ErrExpired) {
		t.Fatalf("Write on expired object: %v", err)
	}
}

// TestS3RoundTrip runs against a local S3-compatible service with the test
// credentials above. It creates and removes a dedicated bucket.
func TestS3RoundTrip(t *testing.T) {
	endpoint := os.Getenv("EPUB_WEB_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("set EPUB_WEB_TEST_S3_ENDPOINT to run against a local S3 service")
	}
	setStorageEnvironment(t, endpoint)
	t.Setenv("EPUB_WEB_S3_BUCKET", "epub-web-test-"+uuid.NewV4().String())
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	store := newStore(t)
	if _, err := store.client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: &store.bucket}); err != nil {
		t.Fatal("could not create local test bucket")
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if _, err := store.client.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: &store.bucket}); err != nil {
			t.Error("could not delete local test bucket")
		}
	})
	input := newKey(t, store, Input)
	output := newKey(t, store, Output)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for _, key := range []Key{input, output} {
			if _, err := store.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: &store.bucket, Key: &key.path}); err != nil {
				t.Error(err)
			}
		}
	})

	put, err := store.PresignPut(ctx, input, 5, "image/png")
	if err != nil {
		t.Fatal(err)
	}
	if status := requestGrant(t, ctx, http.MethodPut, put, "bad!", ""); status < 400 {
		t.Fatalf("signed PUT accepted a different size: HTTP %d", status)
	}
	if status := requestGrant(t, ctx, http.MethodPut, put, "image", ""); status != http.StatusOK {
		t.Fatalf("signed PUT returned HTTP %d", status)
	}
	if status := requestGrant(t, ctx, http.MethodPut, put, "other", ""); status != http.StatusPreconditionFailed {
		t.Fatalf("signed PUT overwrote an existing object: HTTP %d", status)
	}

	info, err := store.Stat(ctx, input)
	if err != nil || info.Size != 5 || info.Revision == "" || info.ContentType != "image/png" {
		t.Fatalf("Stat = %+v, %v", info, err)
	}

	// An output beyond the transfer manager's multipart threshold.
	const outputSize = testOutputParts << 20
	part := strings.Repeat("x", 1<<20)
	err = store.Write(ctx, output, WriteOptions{ContentType: "application/epub+zip", MaxBytes: outputSize}, func(w io.Writer) error {
		for range outputSize / len(part) {
			if _, err := io.WriteString(w, part); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	get, err := store.PresignGet(ctx, output)
	if err != nil {
		t.Fatal(err)
	}
	if status := requestGrant(t, ctx, http.MethodGet, get, "", part); status != http.StatusOK {
		t.Fatalf("signed GET returned HTTP %d", status)
	}
	unsigned := parseSignedURL(t, get)
	unsigned.RawQuery = ""
	if status := requestGrant(t, ctx, http.MethodGet, SignedRequest{URL: unsigned.String()}, "", ""); status < 400 {
		t.Fatal("local S3 exposed the object anonymously")
	}

	reader, err := store.OpenMatching(ctx, input, info.Revision)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reader.Close() }()
	body, err := io.ReadAll(reader)
	if err != nil || string(body) != "image" {
		t.Fatalf("OpenMatching returned %q, %v", body, err)
	}
	if err := store.Seal(ctx, input); err != nil {
		t.Fatal(err)
	}
	if sealed, err := store.Stat(ctx, input); err != nil || sealed.Size != 0 {
		t.Fatalf("Stat on sealed object = %+v, %v", sealed, err)
	}
}

func requestGrant(t *testing.T, ctx context.Context, method string, grant SignedRequest, body, wantPart string) int {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, method, grant.URL, strings.NewReader(body))
	if err != nil {
		t.Fatal("could not build signed request")
	}
	if grant.Headers != nil {
		req.Header = grant.Headers.Clone()
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal("could not send signed request")
	}
	defer func() { _ = resp.Body.Close() }()
	if wantPart != "" && resp.StatusCode == http.StatusOK {
		buffer := make([]byte, len(wantPart))
		for range testOutputParts {
			if _, err := io.ReadFull(resp.Body, buffer); err != nil || string(buffer) != wantPart {
				t.Fatal("unexpected object download contents")
			}
		}
		if _, err := resp.Body.Read(buffer[:1]); !errors.Is(err, io.EOF) {
			t.Fatal("unexpected data at end of download")
		}
	} else if _, err := io.Copy(io.Discard, resp.Body); err != nil {
		t.Fatal("could not drain signed response")
	}
	return resp.StatusCode
}

func TestStorageErrorProtectsRequestDetails(t *testing.T) {
	err := storageError(t.Context(), "test operation", errors.New("https://example.com/?secret=private-data"))
	if err.Error() != "test operation failed" {
		t.Fatal("storage error exposed request details")
	}
}
