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
	"sync"
	"testing"
	"time"
	"uuid"

	gcs "cloud.google.com/go/storage"
	"github.com/publira/epub-web/internal/config"
	"google.golang.org/api/iamcredentials/v1"
	"google.golang.org/api/option"
)

func gcsTestKey(t *testing.T, kind Kind, lifetime time.Duration) Key {
	t.Helper()
	key, err := deriveKey(kind, uuid.NewV4(), uuid.NewV4(), time.Now().Add(lifetime), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func newGCSTestStore(t *testing.T, endpoint string) *gcsStore {
	t.Helper()
	client, err := gcs.NewClient(t.Context(), option.WithEndpoint(endpoint+"/storage/v1/"), option.WithoutAuthentication(),
		gcs.WithXMLReads(), gcs.WithDisabledClientMetrics())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return &gcsStore{bucket: client.Bucket(testBucket)}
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
	store := newGCSTestStore(t, server.URL)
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

// gcsOutputs serves two listing pages and passes each delete to remove, which
// returns the response status.
func gcsOutputs(t *testing.T, names []string, remove func(name string) int) *httptest.Server {
	t.Helper()
	half := len(names) / 2
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		const objects = "/storage/v1/b/" + testBucket + "/o"
		if r.Method == http.MethodDelete {
			w.WriteHeader(remove(strings.TrimPrefix(r.URL.Path, objects+"/")))
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != objects {
			t.Errorf("unexpected Cloud Storage operation %s %s", r.Method, r.URL.Path)
		}
		type item struct {
			Name string `json:"name"`
		}
		var page struct {
			Items []item `json:"items"`
			Next  string `json:"nextPageToken,omitempty"`
		}
		listed := names[half:]
		if r.URL.Query().Get("pageToken") == "" {
			listed, page.Next = names[:half], "second"
		}
		for _, name := range listed {
			page.Items = append(page.Items, item{name})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(page)
	}))
	t.Cleanup(server.Close)
	return server
}

func TestGCSDeleteOutputsRunsWithBoundedConcurrency(t *testing.T) {
	// The ledger lets a session reserve 1,024 extracted images.
	const outputs = 1024
	project, kept := uuid.NewV4(), uuid.NewV4()
	prefix := temporaryPrefix + string(Output) + "/" + project.String() + "/"
	names := []string{prefix + kept.String(), prefix + "unrelated"}
	for range outputs {
		names = append(names, prefix+uuid.NewV4().String())
	}

	var mu sync.Mutex
	active, peak := 0, 0
	deleted := make(map[string]int)
	full := make(chan struct{})
	server := gcsOutputs(t, names, func(name string) int {
		mu.Lock()
		deleted[name]++
		first := len(deleted) == 1
		active++
		if active > peak {
			peak = active
			if peak == gcsDeleteConcurrency {
				close(full)
			}
		}
		mu.Unlock()
		// Hold the deletes until the limit is reached, which sequential ones never do.
		select {
		case <-full:
		case <-time.After(5 * time.Second):
		}
		mu.Lock()
		active--
		mu.Unlock()
		if first {
			return http.StatusNotFound // A previous attempt already removed it.
		}
		return http.StatusNoContent
	})

	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	if err := newGCSTestStore(t, server.URL).DeleteOutputs(ctx, project, map[uuid.UUID]bool{kept: false}); err != nil {
		t.Fatal(err)
	}
	if peak != gcsDeleteConcurrency {
		t.Errorf("%d deletes ran at the same time, want %d", peak, gcsDeleteConcurrency)
	}
	if len(deleted) != outputs {
		t.Errorf("deleted %d outputs, want %d", len(deleted), outputs)
	}
	for _, name := range names[2:] {
		if deleted[name] != 1 {
			t.Fatalf("output was deleted %d times", deleted[name])
		}
	}
}

func TestGCSDeleteOutputsReportsFailedDelete(t *testing.T) {
	project := uuid.NewV4()
	prefix := temporaryPrefix + string(Output) + "/" + project.String() + "/"
	var names []string
	for range 200 {
		names = append(names, prefix+uuid.NewV4().String())
	}
	server := gcsOutputs(t, names, func(name string) int {
		if name == names[0] {
			return http.StatusForbidden
		}
		return http.StatusNoContent
	})
	store := newGCSTestStore(t, server.URL)
	// The deletes canceled by the failure must not hide its cause.
	failure, ok := errors.AsType[*OperationError](store.DeleteOutputs(t.Context(), project, nil))
	if !ok || failure.status != http.StatusForbidden {
		t.Fatalf("DeleteOutputs with a forbidden delete: %v", failure)
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := store.DeleteOutputs(ctx, project, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("DeleteOutputs with a canceled request: %v", err)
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
