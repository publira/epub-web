package upload

import (
	"errors"
	"testing"

	"github.com/google/uuid"
)

func TestConfirmRejectsWrongSizeAndIsolatesSessions(t *testing.T) {
	store := newTestStore(t)
	service, foreign := testSession(store), testSession(store)
	projectID := uuid.New()
	file := File{ID: uuid.New(), Name: "page.png", Size: 3}
	ids := []uuid.UUID{file.ID}
	key, err := service.inputKey(projectID, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); err != nil {
		t.Fatal(err)
	}
	if _, err := foreign.Renew(t.Context(), projectID, ids); !errors.Is(err, ErrMissing) {
		t.Fatalf("expected a missing foreign project, got %v", err)
	}
	store.objects[key] = []byte("wrong")
	if confirmed, err := service.Confirm(t.Context(), projectID, ids); err != nil || len(confirmed) != 0 {
		t.Fatal("confirmation accepted a wrong-sized object")
	}
	store.objects[key] = []byte("png")
	if confirmed, err := service.Confirm(t.Context(), projectID, ids); err != nil || len(confirmed) != 1 {
		t.Fatalf("uploaded object did not confirm: %v", err)
	}
	if grants, err := service.Renew(t.Context(), projectID, ids); err != nil || len(grants) != 1 || grants[0].URL != "" {
		t.Fatal("a confirmed object should not get another PUT URL")
	}
	if err := service.Discard(t.Context(), projectID, ids); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); !errors.Is(err, ErrMissing) {
		t.Fatalf("discarded asset was recognized again: %v", err)
	}
}

func TestLimitsBeforeSigningAndAfterDiscard(t *testing.T) {
	service := testSession(newTestStore(t))
	t.Setenv("EPUB_WEB_MAX_UPLOAD_SIZE", "0")
	t.Setenv("EPUB_WEB_MAX_ASSET_BYTES", "16")
	projectID := uuid.New()
	file := File{ID: uuid.New(), Name: "page.png", Size: 17}
	if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); !errors.Is(err, ErrAssetSize) {
		t.Fatalf("oversized image was accepted: %v", err)
	}
	file.Size = 16
	for range maxAttempts {
		if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); !errors.Is(err, ErrQuota) {
		t.Fatal("signing retries were not bounded")
	}
	if err := service.Discard(t.Context(), projectID, nil); err != nil {
		t.Fatal(err)
	}
	state, err := service.snapshot(t.Context())
	if err != nil || state.Bytes != file.Size || state.Assets != 1 {
		t.Fatal("discard released quota before the old PUT grant could expire")
	}
}
