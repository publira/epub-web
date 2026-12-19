package upload

import (
	"bytes"
	"errors"
	"strings"
	"testing"
	"uuid"

	"github.com/publira/epub-web/internal/storage"
)

func TestConversionVerifiesInputsAndRejectsDuplicateWork(t *testing.T) {
	store := newTestStore(t)
	service := testSession(store)
	projectID := uuid.NewV4()
	file := File{ID: uuid.NewV4(), Name: "page.png", Size: 3}
	ids := []uuid.UUID{file.ID}
	if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Begin(t.Context(), projectID, ids, Build); !errors.Is(err, ErrPending) {
		t.Fatalf("unconfirmed upload was accepted for conversion: %v", err)
	}
	key, err := service.inputKey(projectID, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	store.objects[key] = []byte("png")
	if _, err := service.Confirm(t.Context(), projectID, ids); err != nil {
		t.Fatal(err)
	}

	conversion, err := service.Begin(t.Context(), projectID, ids, Build)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Begin(t.Context(), projectID, ids, Build); !errors.Is(err, ErrBusy) {
		t.Fatalf("concurrent conversion was accepted: %v", err)
	}
	var contents bytes.Buffer
	if err := conversion.Copy(t.Context(), &contents, conversion.Inputs[0]); err != nil || contents.String() != "png" {
		t.Fatalf("confirmed object was not copied: %v", err)
	}
	store.objects[key] = []byte("longer")
	contents.Reset()
	if err := conversion.Copy(t.Context(), &contents, conversion.Inputs[0]); !errors.Is(err, ErrPending) {
		t.Fatalf("oversized download returned %v, want ErrPending", err)
	}
	if int64(contents.Len()) > file.Size {
		t.Fatalf("oversized download wrote %d bytes, want at most %d", contents.Len(), file.Size)
	}
	conversion.End(t.Context())
	retry, err := service.Begin(t.Context(), projectID, ids, Build)
	if err != nil {
		t.Fatalf("released conversion could not be retried: %v", err)
	}
	retry.End(t.Context())
}

func TestBeginSelectionUsesPublishedImagesInRequestOrder(t *testing.T) {
	store := newTestStore(t)
	s := testSession(store)
	ctx := t.Context()
	projectID := uuid.NewV4()
	first := File{ID: uuid.NewV4(), Name: "one.png", Size: 1}
	second := File{ID: uuid.NewV4(), Name: "two.png", Size: 2}
	archive, pending := uuid.NewV4(), uuid.NewV4()
	if err := s.edit(ctx, func(state *ledger, _ bool) error {
		state.Projects = map[uuid.UUID]*project{
			projectID: {
				Mode: Extract, Archive: archive,
				Extracted:      map[uuid.UUID]File{first.ID: first, second.ID: second},
				PendingOutputs: map[uuid.UUID]bool{pending: false},
			},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uuid.UUID{archive, pending} {
		if _, err := s.BeginSelection(ctx, projectID, []uuid.UUID{id}); !errors.Is(err, ErrMissing) {
			t.Fatalf("selecting an unpublished image or ZIP = %v, want ErrMissing", err)
		}
	}

	ids := []uuid.UUID{second.ID, first.ID}
	t.Setenv("EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES", "2")
	if _, err := s.BeginSelection(ctx, projectID, ids); !errors.Is(err, ErrQuota) {
		t.Fatalf("selection over scratch limit = %v, want ErrQuota", err)
	}
	t.Setenv("EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES", "3")
	conversion, err := s.BeginSelection(ctx, projectID, ids)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.BeginSelection(ctx, projectID, ids); !errors.Is(err, ErrBusy) {
		t.Fatalf("overlapping selection = %v, want ErrBusy", err)
	}
	if len(conversion.Inputs) != len(ids) {
		t.Fatalf("selection has %d inputs, want %d", len(conversion.Inputs), len(ids))
	}
	for i, file := range []File{second, first} {
		key, err := s.outputKey(projectID, file.ID)
		if err != nil {
			t.Fatal(err)
		}
		content := strings.Repeat("x", int(file.Size))
		store.objects[key] = []byte(content)
		input := conversion.Inputs[i]
		var copied bytes.Buffer
		if err := conversion.Copy(ctx, &copied, input); err != nil {
			t.Fatal(err)
		}
		if input.Name != file.Name || input.Size != file.Size || copied.String() != content {
			t.Fatalf("selection input %d = %q (%d bytes), contents %q", i, input.Name, input.Size, copied.String())
		}
	}
	conversion.End(ctx)
	retry, err := s.BeginSelection(ctx, projectID, ids)
	if err != nil {
		t.Fatalf("selection after lease release: %v", err)
	}
	retry.End(ctx)
}

func TestExtractDownloadOnlySignsPublishedExtractionObjects(t *testing.T) {
	store := newTestStore(t)
	s := testSession(store)
	ctx := t.Context()
	projectID, buildID, discardedID, otherProject := uuid.NewV4(), uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	image, archive, pending, build, foreign := uuid.NewV4(), uuid.NewV4(), uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	if err := s.edit(ctx, func(state *ledger, _ bool) error {
		state.Projects = map[uuid.UUID]*project{
			projectID: {
				Mode:           Extract,
				Extracted:      map[uuid.UUID]File{image: {ID: image}},
				Archive:        archive,
				PendingOutputs: map[uuid.UUID]bool{pending: false},
			},
			buildID:     {Mode: Build, BuildOutputs: map[uuid.UUID]bool{build: true}},
			discardedID: {Mode: Extract, Discarded: true, Archive: archive},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	other := testSession(store)
	if err := other.edit(ctx, func(state *ledger, _ bool) error {
		state.Projects = map[uuid.UUID]*project{otherProject: {Mode: Extract, Archive: foreign}}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name    string
		project uuid.UUID
		asset   uuid.UUID
		want    error
	}{
		{"image", projectID, image, nil},
		{"archive", projectID, archive, nil},
		{"pending output", projectID, pending, ErrMissing},
		{"build output", buildID, build, ErrMissing},
		{"discarded project", discardedID, archive, ErrMissing},
		{"foreign project", otherProject, foreign, ErrMissing},
	} {
		t.Run(tc.name, func(t *testing.T) {
			signed, err := s.ExtractDownload(t.Context(), tc.project, tc.asset)
			if !errors.Is(err, tc.want) {
				t.Fatalf("ExtractDownload error = %v, want %v", err, tc.want)
			}
			if tc.want == nil {
				assertDownloadPath(t, signed, "/outputs/"+s.projectKey(tc.project).String()+"/"+tc.asset.String())
			} else if signed.URL != "" {
				t.Fatal("rejected download returned a signed URL")
			}
		})
	}
}

func assertDownloadPath(t *testing.T, signed storage.SignedRequest, suffix string) {
	t.Helper()
	path, _, _ := strings.Cut(signed.URL, "?")
	if !strings.HasSuffix(path, suffix) {
		t.Fatal("download URL does not point to the expected session object")
	}
}
