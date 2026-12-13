package upload

import (
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/storage"
)

func TestDiscardRevokesAccessBeforeCleanupAndRetries(t *testing.T) {
	store := newTestStore(t)
	service := testSession(store)
	ctx := t.Context()
	projectID := uuid.New()
	file := File{ID: uuid.New(), Name: "page.png", Size: 3}
	if _, err := service.Sign(ctx, projectID, Build, []File{file}); err != nil {
		t.Fatal(err)
	}
	input, err := service.inputKey(projectID, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	store.objects[input] = []byte("abc")
	ids := []uuid.UUID{file.ID}
	if _, err := service.Confirm(ctx, projectID, ids); err != nil {
		t.Fatal(err)
	}

	conversion, err := service.Begin(ctx, projectID, ids, Build)
	if err != nil {
		t.Fatal(err)
	}
	if err := conversion.updateProject(ctx, func(_ *ledger, p *project) error {
		p.trackOutput(conversion.lease)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	output, err := service.outputKey(projectID, conversion.lease)
	if err != nil {
		t.Fatal(err)
	}

	failure := errors.New("storage unavailable")
	store.sealError, store.deleteError = failure, failure
	if err := service.Discard(ctx, projectID, nil); !errors.Is(err, failure) {
		t.Fatalf("discard error = %v", err)
	}
	if _, err := service.Renew(ctx, projectID, ids); !errors.Is(err, ErrMissing) {
		t.Fatalf("renew after discard = %v", err)
	}
	if err := conversion.updateProject(ctx, func(_ *ledger, _ *project) error { return nil }); !errors.Is(err, ErrMissing) {
		t.Fatalf("publish after discard = %v", err)
	}

	store.sealError, store.deleteError = nil, nil
	if err := service.Discard(ctx, projectID, nil); err != nil {
		t.Fatal(err)
	}
	for _, key := range []storage.Key{input, output} {
		if data, ok := store.objects[key]; !ok || len(data) != 0 {
			t.Fatal("discard did not leave an empty object to block in-flight writes")
		}
	}
	state, err := service.snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	p := state.Projects[projectID]
	if !p.Cleaned || p.Assets[file.ID].Name != "" || state.Bytes != file.Size {
		t.Fatal("discard did not clear filenames and preserve the reservation")
	}
}

func TestDiscardBeforeSignBlocksAProjectFromBeingRecreated(t *testing.T) {
	service := testSession(newTestStore(t))
	ctx := t.Context()
	projectID := uuid.New()
	if err := service.Discard(ctx, projectID, nil); err != nil {
		t.Fatal(err)
	}
	file := File{ID: uuid.New(), Name: "page.png", Size: 1}
	if _, err := service.Sign(ctx, projectID, Build, []File{file}); !errors.Is(err, ErrMissing) {
		t.Fatalf("sign after discard = %v", err)
	}
}
