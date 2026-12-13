package storage

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	gcs "cloud.google.com/go/storage"
	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/config"
	"google.golang.org/api/iamcredentials/v1"
	"google.golang.org/api/option"
)

func gcsTestKey(t *testing.T, kind Kind, lifetime time.Duration) Key {
	t.Helper()
	key, err := deriveKey(kind, uuid.New(), uuid.New(), time.Now().Add(lifetime), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestGCSV4SignedURLs(t *testing.T) {
	const email = "uploads@example.iam.gserviceaccount.com"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/projects/-/serviceAccounts/"+email+":signBlob" {
			t.Error("incorrect IAM signing request")
		}
		var request iamcredentials.SignBlobRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		payload, err := base64.StdEncoding.DecodeString(request.Payload)
		if err != nil || !strings.HasPrefix(string(payload), "GOOG4-RSA-SHA256\n") {
			t.Error("IAM did not receive the V4 signing payload")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"signedBlob":"AQI="}`)
	}))
	defer server.Close()
	signer, err := iamcredentials.NewService(t.Context(), option.WithEndpoint(server.URL), option.WithoutAuthentication())
	if err != nil {
		t.Fatal(err)
	}
	store := &gcsStore{signer: signer, settings: config.GCSSettings{
		Bucket: testBucket, SignerEmail: email, PresignTTL: time.Minute,
	}}
	key := gcsTestKey(t, Input, 30*time.Second)
	grant, err := store.PresignPut(t.Context(), key, 42, "image/png")
	if err != nil {
		t.Fatal(err)
	}
	u := parseSignedURL(t, grant)
	query := u.Query()
	date, err := time.Parse("20060102T150405Z", query.Get("X-Goog-Date"))
	if err != nil {
		t.Fatal(err)
	}
	seconds, err := strconv.Atoi(query.Get("X-Goog-Expires"))
	if err != nil || seconds <= 0 || date.Add(time.Duration(seconds)*time.Second).After(key.expiresAt) {
		t.Fatal("PUT URL expiration exceeded the project deadline")
	}
	if u.Scheme != "https" || u.Host != "storage.googleapis.com" ||
		u.Path != "/"+testBucket+"/"+key.path ||
		!strings.HasPrefix(query.Get("X-Goog-Credential"), email+"/") || query.Get("X-Goog-Signature") != "0102" {
		t.Fatal("incorrect V4 PUT URL")
	}
	want := map[string]string{
		"Cache-Control": privateNoStore, "Content-Type": "image/png",
		"X-Goog-Content-Length-Range": "42,42", "X-Goog-If-Generation-Match": "0",
	}
	signed := strings.Split(query.Get("X-Goog-SignedHeaders"), ";")
	for name, value := range want {
		if grant.Headers.Get(name) != value || !slices.Contains(signed, strings.ToLower(name)) {
			t.Errorf("PUT URL did not sign %s with the required value", name)
		}
	}
	get, err := store.PresignGet(t.Context(), key)
	if err != nil {
		t.Fatal(err)
	}
	parsed := parseSignedURL(t, get)
	if len(get.Headers) != 0 || parsed.Query().Get("X-Goog-SignedHeaders") != "host" ||
		parsed.Query().Has("generation") || parsed.Path != u.Path {
		t.Fatal("GET URL did not address the live object without extra headers")
	}
}

func TestGCSManifestAndInputGenerationConditions(t *testing.T) {
	manifest := gcsTestKey(t, Manifest, time.Minute)
	input := gcsTestKey(t, Input, time.Minute)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, manifest.path):
			w.Header().Set("X-Goog-Generation", "52")
			_, _ = io.WriteString(w, `{}`)
		case r.Method == http.MethodPost && query.Get("name") == manifest.path:
			if query.Get("uploadType") != "multipart" {
				t.Error("manifest did not use a single conditional upload")
			}
			switch query.Get("ifGenerationMatch") {
			case "0", "52":
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"generation":"53","crc32c":"KXvQqg=="}`)
			default:
				w.WriteHeader(http.StatusPreconditionFailed)
			}
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, input.path):
			if r.Header.Get("X-Goog-If-Generation-Match") != "17" ||
				r.Header.Get("Accept-Encoding") != "gzip" || query.Has("generation") {
				t.Error("confirmed input read did not apply its generation to the live object")
			}
			w.WriteHeader(http.StatusPreconditionFailed)
		default:
			t.Errorf("unexpected Cloud Storage operation %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer server.Close()
	client, err := gcs.NewClient(t.Context(), option.WithEndpoint(server.URL+"/storage/v1/"), option.WithoutAuthentication(),
		gcs.WithXMLReads(), gcs.WithDisabledClientMetrics())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()
	store := &gcsStore{bucket: client.Bucket(testBucket)}
	ctx := t.Context()
	data, revision, err := store.ReadManifest(ctx, manifest)
	if err != nil || string(data) != "{}" || revision != "52" {
		t.Fatalf("ReadManifest: %q, %q, %v", data, revision, err)
	}
	for _, match := range []string{"", revision} {
		if err := store.SaveManifest(ctx, manifest, match, data); err != nil {
			t.Fatalf("SaveManifest: %v", err)
		}
	}
	if err := store.SaveManifest(ctx, manifest, "51", data); !errors.Is(err, ErrManifestConflict) {
		t.Fatalf("SaveManifest with a stale generation: %v", err)
	}
	reader, err := store.OpenMatching(ctx, input, "17")
	if reader != nil {
		_ = reader.Close()
	}
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("OpenMatching with a stale generation: %v", err)
	}
}

func TestGCSErrorsDoNotExposeProviderDetails(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cause := errors.New("private-request-details")
	if errors.Is(gcsError(ctx, "test", cause), cause) {
		t.Fatal("provider error escaped")
	}
	cancel()
	if err := gcsError(ctx, "test", cause); !errors.Is(err, context.Canceled) {
		t.Fatalf("lost cancellation: %v", err)
	}
}
