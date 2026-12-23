package upload

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/storage"
)

const encryptionKeyEnv = "EPUB_WEB_STORAGE_ENCRYPTION_KEY"

var (
	testMaster  = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))
	otherMaster = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{8}, 32))
)

// seal encrypts as the browser does, with a nonce that only a test may fix.
func (e envelope) seal(t *testing.T, plain []byte) []byte {
	t.Helper()
	aead, err := e.aead()
	if err != nil {
		t.Fatal(err)
	}
	nonce := []byte("test-nonce-1")
	return aead.Seal(append([]byte(envelopePrefix), nonce...), nonce, plain, e.associatedData())
}

// uploadEncrypted signs and confirms images stored as the browser would.
func uploadEncrypted(t *testing.T, s Service, store *testStore, projectID uuid.UUID, images ...string) []uuid.UUID {
	t.Helper()
	files, ids := make([]File, len(images)), make([]uuid.UUID, len(images))
	for i, image := range images {
		ids[i] = uuid.NewV4()
		files[i] = File{ID: ids[i], Name: "page.png", Size: int64(len(image))}
	}
	grants, err := s.Sign(t.Context(), projectID, Build, files)
	if err != nil {
		t.Fatal(err)
	}
	key, err := s.InputKey(t.Context(), projectID)
	if err != nil {
		t.Fatal(err)
	}
	for i, id := range ids {
		if grants[i].Encryption != inputEncryptionVersion {
			t.Fatalf("grant asks for encryption %d", grants[i].Encryption)
		}
		store.objects[inputKeyFor(t, s, projectID, id)] = envelope{key.Key, projectID, id}.seal(t, []byte(images[i]))
	}
	confirmed, err := s.Confirm(t.Context(), projectID, ids)
	if err != nil || !slices.Equal(confirmed, ids) {
		t.Fatalf("confirmed %v, %v", confirmed, err)
	}
	return ids
}

func inputKeyFor(t *testing.T, s Service, projectID, id uuid.UUID) storage.Key {
	t.Helper()
	key, err := s.inputKey(projectID, id)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func readInput(t *testing.T, s Service, projectID, id uuid.UUID) (string, error) {
	t.Helper()
	conversion, err := s.Begin(t.Context(), projectID, []uuid.UUID{id}, Build)
	if err != nil {
		return "", err
	}
	defer conversion.End(t.Context())
	var contents bytes.Buffer
	err = conversion.Copy(t.Context(), &contents, conversion.Inputs[0])
	return contents.String(), err
}

func TestEnvelopeKnownAnswer(t *testing.T) {
	data, err := os.ReadFile("testdata/envelope.json")
	if err != nil {
		t.Fatal(err)
	}
	var want struct {
		Master, MasterID                string
		Session, Project, Asset         uuid.UUID
		Key, Nonce, Plaintext, Envelope []byte
	}
	if err := json.Unmarshal(data, &want); err != nil {
		t.Fatal(err)
	}
	t.Setenv(encryptionKeyEnv, want.Master)
	s := Service{session: Session{ID: want.Session}}
	mode, err := recordedMode(Build)
	if err != nil || string(mode) != encryptedBuild+want.MasterID {
		t.Fatalf("recorded mode %q, %v", mode, err)
	}
	key, err := s.encryptionKey(mode, want.Project)
	if err != nil || !bytes.Equal(key, want.Key) {
		t.Fatalf("derived a different project key, %v", err)
	}
	plain, err := envelope{key, want.Project, want.Asset}.open(bytes.Clone(want.Envelope))
	if err != nil || !bytes.Equal(plain, want.Plaintext) {
		t.Fatalf("opened %q, %v", plain, err)
	}
}

func TestEnvelopeRejectsAnythingButItsOwnBytes(t *testing.T) {
	own := envelope{bytes.Repeat([]byte{1}, projectKeySize), uuid.NewV4(), uuid.NewV4()}
	sealed := own.seal(t, []byte("image"))
	for i := range sealed {
		tampered := bytes.Clone(sealed)
		tampered[i] ^= 1
		if _, err := own.open(tampered); !errors.Is(err, ErrDecrypt) {
			t.Errorf("changing byte %d returned %v", i, err)
		}
	}
	for size := range sealed {
		if _, err := own.open(bytes.Clone(sealed[:size])); !errors.Is(err, ErrDecrypt) {
			t.Errorf("truncating to %d bytes returned %v", size, err)
		}
	}
	for name, other := range map[string]envelope{
		"key":     {bytes.Repeat([]byte{2}, projectKeySize), own.project, own.asset},
		"project": {own.key, uuid.NewV4(), own.asset},
		"asset":   {own.key, own.project, uuid.NewV4()},
	} {
		if _, err := other.open(bytes.Clone(sealed)); !errors.Is(err, ErrDecrypt) {
			t.Errorf("another %s returned %v", name, err)
		}
	}
	if plain, err := own.open(sealed); err != nil || string(plain) != "image" {
		t.Fatalf("own envelope opened as %q, %v", plain, err)
	}
}

func TestEncryptedBuildInputs(t *testing.T) {
	store := newTestStore(t)
	t.Setenv(encryptionKeyEnv, testMaster)
	s, projectID := testSession(store), uuid.NewV4()
	ids := uploadEncrypted(t, s, store, projectID, "first", "other")
	if image, err := readInput(t, s, projectID, ids[1]); err != nil || image != "other" {
		t.Fatalf("read %q, %v", image, err)
	}

	first := inputKeyFor(t, s, projectID, ids[0])
	original := store.objects[first]
	store.objects[first] = store.objects[inputKeyFor(t, s, projectID, ids[1])]
	if image, err := readInput(t, s, projectID, ids[0]); !errors.Is(err, ErrDecrypt) || image != "" {
		t.Fatalf("swapped object read as %q, %v", image, err)
	}
	// A stored plaintext image must not reach a decoder either.
	store.objects[first] = bytes.Repeat([]byte("x"), len(original))
	if image, err := readInput(t, s, projectID, ids[0]); !errors.Is(err, ErrDecrypt) || image != "" {
		t.Fatalf("plaintext object read as %q, %v", image, err)
	}
	store.objects[first] = append(bytes.Clone(original), 0)
	if image, err := readInput(t, s, projectID, ids[0]); !errors.Is(err, ErrPending) || image != "" {
		t.Fatalf("longer object read as %q, %v", image, err)
	}

	for key, manifest := range store.manifests {
		inputKey, err := s.InputKey(t.Context(), projectID)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(manifest.data, []byte(testMaster)) ||
			bytes.Contains(manifest.data, []byte(base64.StdEncoding.EncodeToString(inputKey.Key))) {
			t.Fatalf("manifest %v holds a key", key)
		}
	}
}

func TestInputKeyBelongsToALiveProjectOfTheSession(t *testing.T) {
	store := newTestStore(t)
	t.Setenv(encryptionKeyEnv, testMaster)
	s, foreign := testSession(store), testSession(store)
	projectID, otherID, extractID, foreignID := uuid.NewV4(), uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	uploadEncrypted(t, s, store, projectID, "image")
	uploadEncrypted(t, s, store, otherID, "image")
	uploadEncrypted(t, foreign, store, foreignID, "image")
	if _, err := s.Sign(t.Context(), extractID, Extract, []File{{ID: uuid.NewV4(), Name: "book.epub", Size: 4}}); err != nil {
		t.Fatal(err)
	}
	key, err := s.InputKey(t.Context(), projectID)
	if err != nil || len(key.Key) != projectKeySize {
		t.Fatalf("own key: %d bytes, %v", len(key.Key), err)
	}
	other, err := s.InputKey(t.Context(), otherID)
	if err != nil || bytes.Equal(other.Key, key.Key) {
		t.Fatalf("projects share a key, %v", err)
	}
	for name, id := range map[string]uuid.UUID{"foreign": foreignID, "Extract": extractID, "unknown": uuid.NewV4()} {
		if _, err := s.InputKey(t.Context(), id); !errors.Is(err, ErrMissing) {
			t.Errorf("key of the %s project returned %v", name, err)
		}
	}
	if err := s.Discard(t.Context(), projectID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.InputKey(t.Context(), projectID); !errors.Is(err, ErrMissing) {
		t.Fatalf("key of a discarded project returned %v", err)
	}
	s.now = func() time.Time { return s.session.Expires }
	if _, err := s.InputKey(t.Context(), otherID); !errors.Is(err, ErrSession) {
		t.Fatalf("key of an expired session returned %v", err)
	}
}

func TestEncryptedSizesSeparateFileLimitsFromStorage(t *testing.T) {
	store := newTestStore(t)
	t.Setenv(encryptionKeyEnv, testMaster)
	t.Setenv("EPUB_WEB_MAX_ASSET_BYTES", "16")
	s, projectID := testSession(store), uuid.NewV4()
	file := File{ID: uuid.NewV4(), Name: "page.png", Size: 16}
	for range 2 { // The same request signs the same object again.
		if _, err := s.Sign(t.Context(), projectID, Build, []File{file}); err != nil {
			t.Fatalf("image at the limit: %v", err)
		}
	}
	state, err := s.snapshot(t.Context())
	if err != nil || state.Bytes != 16+int64(envelopeOverhead) {
		t.Fatalf("charged %d bytes, %v", state.Bytes, err)
	}
	file = File{ID: uuid.NewV4(), Name: "page.png", Size: 17}
	if _, err := s.Sign(t.Context(), projectID, Build, []File{file}); !errors.Is(err, ErrAssetSize) {
		t.Fatalf("image over the limit returned %v", err)
	}

	t.Setenv("EPUB_WEB_MAX_ASSET_BYTES", "0")
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SIZE", "0")
	file.Size = maxProjectSize - int64(envelopeOverhead) + 1
	if _, err := s.Sign(t.Context(), uuid.NewV4(), Build, []File{file}); !errors.Is(err, ErrQuota) {
		t.Fatalf("envelope over the project allowance returned %v", err)
	}
	file.Size--
	if _, err := s.Sign(t.Context(), uuid.NewV4(), Build, []File{file}); err != nil {
		t.Fatalf("envelope at the project allowance: %v", err)
	}
}

func TestProjectsKeepTheirFormatAcrossKeyChanges(t *testing.T) {
	store := newTestStore(t)
	s := testSession(store)
	plainID, encryptedID := uuid.NewV4(), uuid.NewV4()
	plain := File{ID: uuid.NewV4(), Name: "page.png", Size: 5}
	if grants, err := s.Sign(t.Context(), plainID, Build, []File{plain}); err != nil || grants[0].Encryption != 0 {
		t.Fatalf("grant without a key: %+v, %v", grants, err)
	}
	store.objects[inputKeyFor(t, s, plainID, plain.ID)] = []byte("plain")
	if _, err := s.Confirm(t.Context(), plainID, []uuid.UUID{plain.ID}); err != nil {
		t.Fatal(err)
	}

	t.Setenv(encryptionKeyEnv, testMaster)
	encrypted := uploadEncrypted(t, s, store, encryptedID, "secret")[0]
	if image, err := readInput(t, s, plainID, plain.ID); err != nil || image != "plain" {
		t.Fatalf("project from before encryption read as %q, %v", image, err)
	}
	if _, err := s.InputKey(t.Context(), plainID); !errors.Is(err, ErrMissing) {
		t.Fatalf("key of an unencrypted project returned %v", err)
	}

	// Rotation keeps the former key behind the new one.
	t.Setenv(encryptionKeyEnv, otherMaster+","+testMaster)
	if image, err := readInput(t, s, encryptedID, encrypted); err != nil || image != "secret" {
		t.Fatalf("rotated project read as %q, %v", image, err)
	}

	document := &DraftDocument{
		Version: 1, Projects: []uuid.UUID{plainID, encryptedID}, Editor: []byte(`{}`),
		Refs: []DraftRef{
			{Project: plainID, Asset: plain.ID, Kind: "input"},
			{Project: encryptedID, Asset: encrypted, Kind: "input"},
		},
	}
	draft, err := s.ReadDraft(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	draft, err = s.SaveDraft(t.Context(), DraftSave{DraftVersion: draft.DraftVersion, Document: document})
	if err != nil {
		t.Fatal(err)
	}
	restored, err := s.RestoreDraft(t.Context(), draft.DraftVersion)
	if err != nil || len(restored.Available) != 2 || !slices.Equal(restored.Encrypted, []uuid.UUID{encryptedID}) {
		t.Fatalf("restored %+v, %v", restored, err)
	}

	for name, value := range map[string]string{"missing": "", "another": otherMaster, "malformed": testMaster + ",short"} {
		t.Run(name+" key", func(t *testing.T) {
			t.Setenv(encryptionKeyEnv, value)
			_, readErr := readInput(t, s, encryptedID, encrypted)
			_, signErr := s.Sign(t.Context(), encryptedID, Build, []File{{ID: uuid.NewV4(), Name: "page.png", Size: 5}})
			_, renewErr := s.Renew(t.Context(), encryptedID, []uuid.UUID{encrypted})
			_, keyErr := s.InputKey(t.Context(), encryptedID)
			_, draftErr := s.RestoreDraft(t.Context(), draft.DraftVersion)
			for operation, err := range map[string]error{
				"convert": readErr, "sign": signErr, "renew": renewErr, "key": keyErr, "restore": draftErr,
			} {
				if !errors.Is(err, ErrKey) {
					t.Errorf("%s returned %v", operation, err)
				}
			}
			if err := s.Discard(t.Context(), encryptedID, []uuid.UUID{uuid.NewV4()}); err != nil {
				t.Errorf("discard needs no key, got %v", err)
			}
		})
	}

	t.Setenv(encryptionKeyEnv, "short")
	if _, err := s.Sign(t.Context(), uuid.NewV4(), Build, []File{plain}); !errors.Is(err, ErrKey) {
		t.Fatalf("a malformed key signed a new project: %v", err)
	}
	if _, err := s.Sign(t.Context(), uuid.NewV4(), Extract, []File{plain}); err != nil {
		t.Fatalf("Extract depends on the key: %v", err)
	}
}

func TestUnrecognizedInputFormatIsRefused(t *testing.T) {
	s := testSession(newTestStore(t))
	projectID, id := uuid.NewV4(), uuid.NewV4()
	if err := s.edit(t.Context(), func(state *ledger, _ bool) error {
		state.Projects = map[uuid.UUID]*project{projectID: {
			Mode:   Mode(strings.Replace(encryptedBuild, "v1", "v2", 1) + "0123456789abcdef"),
			Assets: map[uuid.UUID]asset{id: {Name: "page.png", Size: 9}},
		}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Renew(t.Context(), projectID, []uuid.UUID{id}); !errors.Is(err, ErrMissing) {
		t.Fatalf("a later format was renewed: %v", err)
	}
}
