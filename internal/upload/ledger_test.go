package upload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/config"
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
	// latency delays manifest reads and writes, as a round trip to the
	// bucket would.
	latency time.Duration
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
	time.Sleep(s.latency)
	s.mu.Lock()
	defer s.mu.Unlock()
	value, ok := s.manifests[key]
	if !ok {
		return nil, "", storage.ErrNotFound
	}
	return value.data, value.revision, nil
}

func (s *testStore) SaveManifest(_ context.Context, key storage.Key, revision string, data []byte) error {
	time.Sleep(s.latency)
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
	if (revision != "" && revision != "confirmed-revision") || s.objects[key] == nil {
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
	return Service{store: store, session: Session{ID: uuid.NewV4(), Expires: now.Add(time.Hour)},
		now: func() time.Time { return now }}
}

func TestExistingLedgerUUIDJSON(t *testing.T) {
	// An existing manifest uses UUID strings for map keys and values. Some
	// zero UUIDs are serialized explicitly, while omitzero fields are absent.
	const manifest = `{
		"Projects": {
			"67e55044-10b1-426f-9247-bb680e5fe0c8": {
				"Mode":"extract", "Discarded":false, "Assets":{
					"9f764798-f695-4d81-8278-575308d7024f": {
						"Name":"book.epub", "Size":3, "Attempts":1, "Discarded":false, "ETag":"revision"
					}
				},
				"Extracted":{
					"cb50f121-633a-4f48-b86c-8cd8d1819060": {
						"id":"cb50f121-633a-4f48-b86c-8cd8d1819060", "name":"page.png", "size":2
					}
				}
			}
		},
		"Draft":{"Revision":"00000000-0000-0000-0000-000000000000", "Document":null, "Cleanup":[]},
		"Assets":1, "Bytes":3, "OutputBytes":2, "OutputImages":1, "Minute":0, "Requests":0,
		"Total":0, "DeletionMinute":0, "Deletions":0, "TotalDeletions":0
	}`
	var state ledger
	if err := json.Unmarshal([]byte(manifest), &state); err != nil {
		t.Fatal(err)
	}
	projectID := uuid.MustParse("67e55044-10b1-426f-9247-bb680e5fe0c8")
	assetID := uuid.MustParse("9f764798-f695-4d81-8278-575308d7024f")
	imageID := uuid.MustParse("cb50f121-633a-4f48-b86c-8cd8d1819060")
	p := state.Projects[projectID]
	if p == nil || p.Assets[assetID].Revision != "revision" || p.Extracted[imageID].ID != imageID {
		t.Fatalf("manifest UUIDs were decoded incorrectly: %+v", p)
	}
	if p.Lease != uuid.Nil() || p.Archive != uuid.Nil() || state.Draft.Revision != uuid.Nil() {
		t.Fatal("manifest zero UUIDs were decoded incorrectly")
	}
	got, err := json.Marshal(state)
	if err != nil {
		t.Fatal(err)
	}
	var want bytes.Buffer
	if err := json.Compact(&want, []byte(manifest)); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want.Bytes()) {
		t.Errorf("manifest round trip = %s, want %s", got, want.Bytes())
	}
}

func TestConcurrentReservationsSharePageQuota(t *testing.T) {
	store := newTestStore(t)
	t.Setenv("EPUB_WEB_MAX_PAGES", "1")
	service := testSession(store)
	projectID := uuid.NewV4()
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := service.Sign(t.Context(), projectID, Build, []File{{ID: uuid.NewV4(), Name: "page.png", Size: 10}})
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
	projectID, assetID := uuid.NewV4(), uuid.NewV4()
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
	project, file := uuid.NewV4(), File{ID: uuid.NewV4(), Name: "page.png", Size: 1}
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

func TestSessionAdmissionResetsAtTheNextHour(t *testing.T) {
	store := newTestStore(t)
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", "")
	now := time.Now().Truncate(time.Hour)
	newSession := func() Service {
		return Service{
			store:   store,
			session: Session{ID: uuid.NewV4(), Expires: now.Add(2 * time.Hour)},
			now:     func() time.Time { return now },
		}
	}
	ctx := t.Context()
	first := newSession()
	if err := first.access(ctx, false); !errors.Is(err, ErrMissing) {
		t.Fatalf("access without creation = %v, want ErrMissing", err)
	}
	if err := first.access(ctx, true); err != nil {
		t.Fatal(err)
	}
	for i := 1; i < config.DefaultMaxUploadSessions; i++ {
		if err := newSession().access(ctx, true); err != nil {
			t.Fatalf("admit session %d: %v", i+1, err)
		}
	}
	next := newSession()
	if err := next.access(ctx, true); !errors.Is(err, ErrRate) {
		t.Fatalf("admit beyond the hourly limit = %v, want ErrRate", err)
	}
	if err := first.admit(ctx); err != nil {
		t.Fatalf("previously admitted session was blocked: %v", err)
	}
	now = now.Add(time.Hour)
	if err := next.access(ctx, true); err != nil {
		t.Fatalf("admission did not reset at the next hour: %v", err)
	}
}

func TestCleanupHasSeparateMinuteAndSessionAllowances(t *testing.T) {
	s := testSession(newTestStore(t))
	now := s.now().Truncate(time.Minute)
	s.now = func() time.Time { return now }
	ctx := t.Context()
	for i := range maxPerMinute {
		if err := s.access(ctx, true); err != nil {
			t.Fatalf("access %d: %v", i+1, err)
		}
	}
	if err := s.access(ctx, true); !errors.Is(err, ErrRate) {
		t.Fatalf("access above the minute limit = %v, want ErrRate", err)
	}

	const perMinute = 60
	for i := range maxRequests {
		if i > 0 && i%perMinute == 0 {
			now = now.Add(time.Minute)
		}
		if err := s.chargeAccess(ctx, false, cleanupAccess); err != nil {
			t.Fatalf("cleanup %d: %v", i+1, err)
		}
		if i == perMinute-1 {
			if err := s.chargeAccess(ctx, false, cleanupAccess); !errors.Is(err, ErrRate) {
				t.Fatalf("cleanup above the minute limit = %v, want ErrRate", err)
			}
		}
	}
	now = now.Add(time.Minute)
	if err := s.chargeAccess(ctx, false, cleanupAccess); !errors.Is(err, ErrRequests) {
		t.Fatalf("cleanup above the session limit = %v, want ErrRequests", err)
	}
	if err := s.access(ctx, false); err != nil {
		t.Fatalf("cleanup spent the regular session allowance: %v", err)
	}
	state, err := s.snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.Total != maxPerMinute+1 || state.TotalDeletions != maxRequests {
		t.Fatalf("request totals = %d regular, %d cleanup", state.Total, state.TotalDeletions)
	}
}

func TestManifestFitsFullDraftAndExtractionAllowances(t *testing.T) {
	s := testSession(newTestStore(t))
	// Quotes require two JSON bytes each. Use the maximum accepted name
	// length for both input records and extracted image descriptors.
	name := strings.Repeat(`"`, 255)
	editorPrefix, editorSuffix := `{"title":"`, `"}`
	editor := json.RawMessage(editorPrefix + strings.Repeat("a", MaxDraftBytes-len(editorPrefix)-len(editorSuffix)) + editorSuffix)
	doc := DraftDocument{Version: 1, Editor: editor}
	state := ledger{
		Projects:       make(map[uuid.UUID]*project),
		Assets:         maxTotalAssets,
		Bytes:          maxTotalSize,
		OutputBytes:    maxTotalSize,
		OutputImages:   2 * maxTotalAssets,
		Requests:       maxPerMinute,
		Total:          maxRequests,
		Deletions:      60,
		TotalDeletions: maxRequests,
	}
	const extractProjects = 2 * maxTotalAssets / MaxAssets
	const buildProjects = maxProjects - extractProjects
	const buildAssets = maxTotalAssets - extractProjects
	for i := range maxProjects {
		projectID := uuid.NewV4()
		doc.Projects = append(doc.Projects, projectID)
		p := &project{
			Mode: Extract, Assets: make(map[uuid.UUID]asset),
			Lease: uuid.NewV4(), LeaseEnd: s.now().Add(ConversionTimeout),
			PutExpires: s.session.Expires,
		}
		state.Projects[projectID] = p
		inputCount := 1
		if i < extractProjects {
			p.Extracted = make(map[uuid.UUID]File, MaxAssets)
			p.Archive = uuid.NewV4()
			for range MaxAssets {
				file := File{ID: uuid.NewV4(), Name: name, Size: maxTotalSize / (4 * maxTotalAssets)}
				p.Extracted[file.ID] = file
			}
		} else {
			p.Mode = encryptedBuild + "0123456789abcdef"
			p.BuildOutputs = map[uuid.UUID]bool{uuid.NewV4(): true}
			inputCount = buildAssets / buildProjects
			if i-extractProjects < buildAssets%buildProjects {
				inputCount++
			}
		}
		for range inputCount {
			p.Assets[uuid.NewV4()] = asset{
				Name: name, Size: maxTotalSize / maxTotalAssets,
				Attempts: maxAttempts, Revision: `"` + strings.Repeat("f", 32) + `-10000"`,
			}
		}
	}
	for i := range 3*MaxAssets + 3 {
		doc.Refs = append(doc.Refs, DraftRef{Project: doc.Projects[i%maxProjects], Asset: uuid.NewV4(), Kind: "output"})
	}
	if err := doc.validate(); err != nil {
		t.Fatalf("invalid maximum-size draft fixture: %v", err)
	}
	state.Draft = draftRecord{
		Document: &doc, Revision: uuid.NewV4(), WriteID: uuid.NewV4(), BaseRevision: uuid.NewV4(),
	}
	for range maxRequests {
		state.Projects[uuid.NewV4()] = &project{Discarded: true, Cleaned: true}
	}

	ctx := t.Context()
	if err := s.edit(ctx, func(current *ledger, _ bool) error {
		*current = state
		return nil
	}); err != nil {
		t.Fatalf("saving the full ledger under the %d-byte limit: %v", storage.MaxManifestBytes, err)
	}
	key, err := s.ledgerKey()
	if err != nil {
		t.Fatal(err)
	}
	data, _, err := s.store.ReadManifest(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("full session ledger uses %d of %d bytes", len(data), storage.MaxManifestBytes)
	if len(data) >= storage.MaxManifestBytes {
		t.Fatalf("ledger uses %d bytes, want less than %d", len(data), storage.MaxManifestBytes)
	}
}

// admissionSession opens a new session at now on a store shared with others.
func admissionSession(store *testStore, now time.Time, client string) Service {
	return Service{store: store, client: client, session: Session{ID: uuid.NewV4(), Expires: now.Add(3 * time.Hour)},
		now: func() time.Time { return now }}
}

func TestAdmissionCapRejectsNewProjects(t *testing.T) {
	store := newTestStore(t)
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", "1")
	now := time.Now().Truncate(time.Second)
	sign := func(service Service) error {
		_, err := service.Sign(t.Context(), uuid.NewV4(), Build, []File{{ID: uuid.NewV4(), Name: "page.png", Size: 10}})
		return err
	}
	admitted := admissionSession(store, now, "")
	if err := sign(admitted); err != nil {
		t.Fatal(err)
	}
	if err := sign(admissionSession(store, now, "")); !errors.Is(err, ErrRate) {
		t.Fatalf("expected a new session to be rejected, got %v", err)
	}
	if err := sign(admitted); err != nil {
		t.Fatalf("expected the admitted session to keep working, got %v", err)
	}
}

func TestUnlimitedAdmission(t *testing.T) {
	store := newTestStore(t)
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", "0")
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS_PER_CLIENT", "0")
	now := time.Now()
	for range 200 {
		if err := admissionSession(store, now, "client").admit(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if len(store.manifests) != 0 {
		t.Fatalf("expected no admission manifests, got %d", len(store.manifests))
	}
}

func TestClientAdmissionCap(t *testing.T) {
	store := newTestStore(t)
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", "4")
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS_PER_CLIENT", "2")
	hour := time.Now().Truncate(time.Hour)
	for range 2 {
		if err := admissionSession(store, hour, "attacker").admit(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	for range 5 {
		if err := admissionSession(store, hour, "attacker").admit(t.Context()); !errors.Is(err, ErrRate) {
			t.Fatalf("expected the client allowance to be exhausted, got %v", err)
		}
	}
	// Rejected sessions must not spend the deployment allowance.
	for _, client := range []string{"visitor", "visitor"} {
		if err := admissionSession(store, hour, client).admit(t.Context()); err != nil {
			t.Fatalf("expected another client to be admitted, got %v", err)
		}
	}
	if err := admissionSession(store, hour, "another").admit(t.Context()); !errors.Is(err, ErrRate) {
		t.Fatalf("expected the deployment allowance to be exhausted, got %v", err)
	}
	if err := admissionSession(store, hour.Add(time.Hour), "attacker").admit(t.Context()); err != nil {
		t.Fatalf("expected a new client allowance in the next hour, got %v", err)
	}
}

func TestShardedAdmissionKeepsTheDeploymentCap(t *testing.T) {
	store := newTestStore(t)
	const limit = 3*admissionShard + 5
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", strconv.Itoa(limit))
	hour := time.Now().Truncate(time.Hour)
	admitted := 0
	for range 2 * limit {
		err := admissionSession(store, hour, "").admit(t.Context())
		switch {
		case err == nil:
			admitted++
		case !errors.Is(err, ErrRate):
			t.Fatal(err)
		}
	}
	if admitted != limit {
		t.Fatalf("expected %d admitted sessions, got %d", limit, admitted)
	}
	if len(store.manifests) != 4 {
		t.Fatalf("expected 4 admission shards, got %d", len(store.manifests))
	}
	for key, value := range store.manifests {
		if len(value.data) > storage.MaxManifestBytes {
			t.Fatalf("admission shard %v holds %d bytes", key, len(value.data))
		}
	}
}

func TestConcurrentAdmissionsBackOff(t *testing.T) {
	store := newTestStore(t)
	store.latency = 2 * time.Millisecond
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SESSIONS", "")
	hour := time.Now().Truncate(time.Hour)
	const sessions = 48
	results := make(chan error, sessions)
	for range sessions {
		go func() { results <- admissionSession(store, hour, "").admit(t.Context()) }()
	}
	for range sessions {
		if err := <-results; err != nil {
			t.Fatalf("expected concurrent admissions to succeed, got %v", err)
		}
	}
}
