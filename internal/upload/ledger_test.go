package upload

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/storage"
)

type manifestValue struct {
	data     []byte
	revision string
}

type testStore struct {
	storage.Backend
	mu          sync.Mutex
	manifests   map[storage.Key]manifestValue
	objects     map[storage.Key][]byte
	sealError   error
	deleteError error
}

func newTestStore(t *testing.T) *testStore {
	t.Helper()
	t.Setenv("EPUB_WEB_GCS_BUCKET", "")
	t.Setenv("EPUB_WEB_S3_BUCKET", "temporary-books")
	t.Setenv("EPUB_WEB_S3_REGION", "us-east-1")
	t.Setenv("EPUB_WEB_S3_ACCESS_KEY_ID", "test-user")
	t.Setenv("EPUB_WEB_S3_SECRET_ACCESS_KEY", "test-secret")
	store, err := storage.FromEnvironment(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return &testStore{
		Backend: store, manifests: make(map[storage.Key]manifestValue), objects: make(map[storage.Key][]byte),
	}
}

func (s *testStore) ReadManifest(_ context.Context, key storage.Key) ([]byte, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	value, ok := s.manifests[key]
	if !ok {
		return nil, "", storage.ErrNotFound
	}
	return value.data, value.revision, nil
}

func (s *testStore) SaveManifest(_ context.Context, key storage.Key, revision string, data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	value := s.manifests[key]
	if revision != value.revision {
		return storage.ErrManifestConflict
	}
	prev, _ := strconv.Atoi(revision)
	s.manifests[key] = manifestValue{data: data, revision: strconv.Itoa(prev + 1)}
	return nil
}

func (*testStore) PresignPut(_ context.Context, _ storage.Key, _ int64, _ string) (storage.SignedRequest, error) {
	return storage.SignedRequest{URL: "https://example.com/temporary-input"}, nil
}

func (s *testStore) Stat(_ context.Context, key storage.Key) (storage.Object, error) {
	data, ok := s.objects[key]
	if !ok {
		return storage.Object{}, storage.ErrNotFound
	}
	return storage.Object{Size: int64(len(data)), Revision: "confirmed-revision"}, nil
}

func (s *testStore) OpenMatching(_ context.Context, key storage.Key, revision string) (io.ReadCloser, error) {
	if revision != "confirmed-revision" || s.objects[key] == nil {
		return nil, storage.ErrNotFound
	}
	return io.NopCloser(bytes.NewReader(s.objects[key])), nil
}

func (s *testStore) Seal(_ context.Context, key storage.Key) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sealError != nil {
		return s.sealError
	}
	s.objects[key] = []byte{}
	return nil
}

func (s *testStore) DeleteOutputs(_ context.Context, _ uuid.UUID, _ map[uuid.UUID]bool) error {
	return s.deleteError
}

func testSession(store *testStore) Service {
	now := time.Now().Truncate(time.Second)
	return Service{store: store, session: Session{ID: uuid.New(), Expires: now.Add(time.Hour)},
		now: func() time.Time { return now }}
}

func TestConcurrentReservationsSharePageQuota(t *testing.T) {
	store := newTestStore(t)
	t.Setenv("EPUB_WEB_MAX_PAGES", "1")
	service := testSession(store)
	projectID := uuid.New()
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := service.Sign(t.Context(), projectID, Build, []File{{ID: uuid.New(), Name: "page.png", Size: 10}})
			results <- err
		}()
	}
	successes := 0
	for range 2 {
		err := <-results
		switch {
		case err == nil:
			successes++
		case errors.Is(err, ErrPages):
		default:
			t.Fatal(err)
		}
	}
	if successes != 1 {
		t.Fatalf("expected one successful reservation, got %d", successes)
	}
}

func TestExpiredSessionCannotUseExistingManifest(t *testing.T) {
	service := testSession(newTestStore(t))
	projectID, assetID := uuid.New(), uuid.New()
	if _, err := service.Sign(t.Context(), projectID, Extract, []File{{ID: assetID, Name: "book.epub", Size: 7}}); err != nil {
		t.Fatal(err)
	}
	service.now = func() time.Time { return service.session.Expires }
	if _, err := service.Renew(t.Context(), projectID, []uuid.UUID{assetID}); !errors.Is(err, ErrSession) {
		t.Fatalf("expected expired session, got %v", err)
	}
}

func TestSessionRequestLimitAllowsDraftSavesAndResetsWithNewSession(t *testing.T) {
	ctx := t.Context()
	store := newTestStore(t)
	service := testSession(store)
	now := service.now().Truncate(time.Minute)
	service.now = func() time.Time { return now }
	secret := []byte("test session secret")
	visit := func(previous *http.Cookie) *http.Cookie {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		if previous != nil {
			req.AddCookie(previous)
		}
		rec := httptest.NewRecorder()
		ensureCookie(rec, req, secret, now, time.Hour)
		response := rec.Result()
		defer func() { _ = response.Body.Close() }()
		cookies := response.Cookies()
		if len(cookies) != 1 {
			t.Fatal("expected a new upload session cookie")
		}
		req = httptest.NewRequest(http.MethodGet, "/", nil)
		req.AddCookie(cookies[0])
		session, err := readSession(req, secret, now)
		if err != nil {
			t.Fatal(err)
		}
		service.session = session
		return cookies[0]
	}
	cookie := visit(nil)
	for i := range maxRequests {
		if i > 0 && i%maxPerMinute == 0 {
			now = now.Add(time.Minute)
		}
		if err := service.access(ctx, true); err != nil {
			t.Fatalf("request %d: %v", i+1, err)
		}
	}

	now = now.Add(time.Minute)
	project, file := uuid.New(), File{ID: uuid.New(), Name: "page.png", Size: 1}
	if _, err := service.Sign(ctx, project, Build, []File{file}); !errors.Is(err, ErrRequests) {
		t.Fatalf("sign at session request limit = %v", err)
	}
	if _, err := service.SaveDraft(ctx, DraftSave{DraftVersion: DraftVersion{Scope: service.draftScope()}}); err != nil {
		t.Fatalf("draft save at session request limit: %v", err)
	}

	now = service.session.Expires
	visit(cookie)
	if _, err := service.Sign(ctx, project, Build, []File{file}); err != nil {
		t.Fatalf("sign with a fresh session: %v", err)
	}
}
