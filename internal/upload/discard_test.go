package upload

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/storage"
)

func TestDiscardRecoversProjectSlotWithoutReusingTheProjectID(t *testing.T) {
	for _, expire := range []bool{false, true} {
		name := "cleanup"
		if expire {
			name = "grant expiry"
		}
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			store := newTestStore(t)
			service := testSession(store)
			now := service.now()
			service.now = func() time.Time { return now }
			projects := make([]uuid.UUID, maxProjects)
			file := File{ID: uuid.New(), Name: "page.png", Size: 1}
			sign := func(project uuid.UUID) error {
				_, err := service.Sign(ctx, project, Build, []File{file})
				return err
			}
			for i := range projects {
				projects[i] = uuid.New()
				if err := sign(projects[i]); err != nil {
					t.Fatal(err)
				}
			}
			discarded := projects[0]
			next, discardBeforeSign := uuid.New(), uuid.New()
			if err := sign(next); !errors.Is(err, ErrProjects) {
				t.Fatalf("sign at project limit = %v", err)
			}
			if err := service.Discard(ctx, discardBeforeSign, nil); err != nil {
				t.Fatal(err)
			}

			failure := errors.New("storage unavailable")
			store.sealError = failure
			now = now.Add(time.Minute)
			if _, err := service.Renew(ctx, discarded, []uuid.UUID{file.ID}); err != nil {
				t.Fatal(err)
			}
			if err := service.Discard(ctx, discarded, nil); !errors.Is(err, failure) {
				t.Fatalf("discard with unavailable storage = %v", err)
			}
			now = now.Add(store.PresignTTL())
			if err := sign(next); !errors.Is(err, ErrProjects) {
				t.Fatalf("sign while a renewed grant could still be valid = %v", err)
			}

			if expire {
				now = now.Add(time.Minute)
			} else {
				store.sealError = nil
				if err := service.Discard(ctx, discarded, nil); err != nil {
					t.Fatal(err)
				}
			}
			if err := sign(next); err != nil {
				t.Fatalf("sign after a project slot is freed: %v", err)
			}
			for _, id := range []uuid.UUID{discarded, discardBeforeSign} {
				if err := sign(id); !errors.Is(err, ErrMissing) {
					t.Fatalf("sign with a discarded ID = %v", err)
				}
			}
			state, err := service.snapshot(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if state.Assets != maxProjects+1 || state.Bytes != int64(maxProjects+1)*file.Size {
				t.Fatal("reclaiming a project slot changed the session's file or byte reservations")
			}
		})
	}
}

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
