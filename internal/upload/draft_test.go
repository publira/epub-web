package upload

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
	"uuid"
)

func TestDraftSavesShareMinuteLimitWithoutSpendingSessionRequests(t *testing.T) {
	ctx := t.Context()
	service := testSession(newTestStore(t))
	now := service.now().Truncate(time.Minute)
	service.now = func() time.Time { return now }
	draft, err := service.ReadDraft(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.access(ctx, true); err != nil {
		t.Fatal(err)
	}
	for range maxPerMinute - 1 {
		draft, err = service.SaveDraft(ctx, DraftSave{DraftVersion: draft.DraftVersion})
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := service.SaveDraft(ctx, DraftSave{DraftVersion: draft.DraftVersion}); !errors.Is(err, ErrRate) {
		t.Fatalf("draft save at minute limit = %v", err)
	}
	if err := service.access(ctx, false); !errors.Is(err, ErrRate) {
		t.Fatalf("upload request at minute limit = %v", err)
	}
	now = now.Add(time.Minute)
	if _, err := service.SaveDraft(ctx, DraftSave{DraftVersion: draft.DraftVersion}); err != nil {
		t.Fatalf("draft save in the next minute: %v", err)
	}
	state, err := service.snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if state.Total != 1 || state.Requests != 1 {
		t.Fatalf("request counters after minute reset: total = %d, minute = %d", state.Total, state.Requests)
	}
}

func TestDraftRestoresCompletedPUTAndChecksObjectPresence(t *testing.T) {
	store := newTestStore(t)
	service := testSession(store)
	ctx := t.Context()
	initial, err := service.ReadDraft(ctx)
	if err != nil || initial.Saved || initial.Expires != service.session.Expires {
		t.Fatalf("unexpected initial draft: %+v, %v", initial, err)
	}

	projectID := uuid.NewV4()
	uploaded, interrupted, expired := uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	files := []File{
		{ID: uploaded, Name: "first.png", Size: 5},
		{ID: interrupted, Name: "second.png", Size: 5},
		{ID: expired, Name: "third.png", Size: 5},
	}
	if _, err := service.Sign(ctx, projectID, Build, files); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uuid.UUID{uploaded, expired} {
		key, err := service.inputKey(projectID, id)
		if err != nil {
			t.Fatal(err)
		}
		store.objects[key] = []byte("image")
		if id == expired {
			if _, err := service.Confirm(ctx, projectID, []uuid.UUID{id}); err != nil {
				t.Fatal(err)
			}
			delete(store.objects, key)
		}
	}
	document := &DraftDocument{
		Version: 1, Projects: []uuid.UUID{projectID}, Editor: []byte(`{"title":"Book"}`),
		Refs: []DraftRef{
			{Project: projectID, Asset: uploaded, Kind: "input"},
			{Project: projectID, Asset: interrupted, Kind: "input"},
			{Project: projectID, Asset: expired, Kind: "input"},
		},
	}
	saved, err := service.SaveDraft(ctx, DraftSave{DraftVersion: initial.DraftVersion, Document: document})
	if err != nil || !saved.Saved {
		t.Fatalf("save: %+v, %v", saved, err)
	}
	restored, err := service.RestoreDraft(ctx, saved.DraftVersion)
	if err != nil || string(restored.Document.Editor) != string(document.Editor) ||
		!slices.Equal(restored.Available, document.Refs[:1]) {
		t.Fatalf("restore returned unexpected files: %+v, %v", restored, err)
	}
	conversion, err := service.Begin(ctx, projectID, []uuid.UUID{uploaded}, Build)
	if err != nil || conversion.Inputs[0].Name != "first.png" {
		t.Fatalf("completed PUT was not usable for conversion: %+v, %v", conversion, err)
	}
	conversion.End(ctx)

	other := testSession(store)
	if _, err := other.RestoreDraft(ctx, saved.DraftVersion); !errors.Is(err, ErrSession) {
		t.Fatalf("foreign session could restore document: %v", err)
	}
	service.now = func() time.Time { return service.session.Expires }
	if _, err := service.RestoreDraft(ctx, saved.DraftVersion); !errors.Is(err, ErrSession) {
		t.Fatalf("expired session could restore document: %v", err)
	}
}

func TestDraftConcurrentSavesAndDiscardDoNotReviveStaleVersions(t *testing.T) {
	store := newTestStore(t)
	service := testSession(store)
	ctx := t.Context()
	initial, err := service.ReadDraft(ctx)
	if err != nil {
		t.Fatal(err)
	}
	projectID, assetID := uuid.NewV4(), uuid.NewV4()
	if _, err := service.Sign(ctx, projectID, Extract, []File{{ID: assetID, Name: "book.epub", Size: 4}}); err != nil {
		t.Fatal(err)
	}
	document := &DraftDocument{Version: 1, Projects: []uuid.UUID{projectID}, Editor: []byte(`{}`)}
	type result struct {
		status DraftStatus
		err    error
	}
	results := make(chan result, 2)
	for range 2 {
		go func() {
			status, err := service.SaveDraft(ctx, DraftSave{DraftVersion: initial.DraftVersion, Document: document})
			results <- result{status: status, err: err}
		}()
	}
	first, second := <-results, <-results
	if errors.Is(first.err, ErrDraftConflict) {
		first, second = second, first
	}
	if first.err != nil || !errors.Is(second.err, ErrDraftConflict) {
		t.Fatalf("one concurrent save should succeed: %v, %v", first.err, second.err)
	}

	if _, err := service.DiscardDraft(ctx, initial.DraftVersion); !errors.Is(err, ErrDraftConflict) {
		t.Fatalf("stale discard did not conflict: %v", err)
	}
	store.sealError = errors.New("temporary outage")
	if _, err := service.DiscardDraft(ctx, first.status.DraftVersion); !errors.Is(err, store.sealError) {
		t.Fatalf("cleanup failure was not reported: %v", err)
	}
	pending, err := service.ReadDraft(ctx)
	if err != nil || pending.Saved || !pending.Deleting {
		t.Fatalf("discarded draft should only expose pending cleanup: %+v, %v", pending, err)
	}
	if _, err := service.Renew(ctx, projectID, []uuid.UUID{assetID}); !errors.Is(err, ErrMissing) {
		t.Fatalf("discard should revoke access before cleanup: %v", err)
	}
	if _, err := service.SaveDraft(ctx, DraftSave{DraftVersion: first.status.DraftVersion, Document: document}); !errors.Is(err, ErrDraftConflict) {
		t.Fatalf("stale save resurrected a discarded draft: %v", err)
	}
	store.sealError = nil
	discarded, err := service.DiscardDraft(ctx, pending.DraftVersion)
	if err != nil || discarded.Saved || discarded.Deleting {
		t.Fatalf("discard retry failed: %+v, %v", discarded, err)
	}
}

func TestDraftInvalidOrOversizedSaveKeepsLastRevision(t *testing.T) {
	service := testSession(newTestStore(t))
	ctx := t.Context()
	initial, err := service.ReadDraft(ctx)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := service.SaveDraft(ctx, DraftSave{DraftVersion: initial.DraftVersion, Document: &DraftDocument{Version: 1, Editor: []byte(`{}`)}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.SaveDraft(ctx, DraftSave{DraftVersion: saved.DraftVersion, Document: &DraftDocument{Version: 2, Editor: []byte(`{}`)}}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unsupported version should fail: %v", err)
	}
	oversized := &DraftDocument{Version: 1, Editor: []byte(`{"title":"` + strings.Repeat("a", MaxDraftBytes) + `"}`)}
	if _, err := service.SaveDraft(ctx, DraftSave{DraftVersion: saved.DraftVersion, Document: oversized}); !errors.Is(err, ErrQuota) {
		t.Fatalf("oversized document should fail: %v", err)
	}
	if _, err := service.RestoreDraft(ctx, saved.DraftVersion); err != nil {
		t.Fatalf("failed saves affected last good draft: %v", err)
	}
}

func TestClosingDraftSaveSupersedesOnlyItsOwnEarlierWrite(t *testing.T) {
	for _, finalFirst := range []bool{true, false} {
		service := testSession(newTestStore(t))
		ctx := t.Context()
		initial, err := service.ReadDraft(ctx)
		if err != nil {
			t.Fatal(err)
		}
		earlier := DraftSave{
			DraftVersion: initial.DraftVersion, WriteID: uuid.NewV4(),
			Document: &DraftDocument{Version: 1, Editor: []byte(`{"title":"Earlier"}`)},
		}
		final := DraftSave{
			DraftVersion: initial.DraftVersion, WriteID: uuid.NewV4(), Supersedes: earlier.WriteID,
			Document: &DraftDocument{Version: 1, Editor: []byte(`{"title":"Latest"}`)},
		}
		if !finalFirst {
			if _, err := service.SaveDraft(ctx, earlier); err != nil {
				t.Fatal(err)
			}
		}
		saved, err := service.SaveDraft(ctx, final)
		if err != nil {
			t.Fatal(err)
		}
		if finalFirst {
			if _, err := service.SaveDraft(ctx, earlier); !errors.Is(err, ErrDraftConflict) {
				t.Fatalf("late save should conflict: %v", err)
			}
		}
		restored, err := service.RestoreDraft(ctx, saved.DraftVersion)
		if err != nil || string(restored.Document.Editor) != string(final.Document.Editor) {
			t.Fatalf("latest values were not restored: %+v, %v", restored, err)
		}
		if _, err := service.DiscardDraft(ctx, saved.DraftVersion); err != nil {
			t.Fatal(err)
		}
		if _, err := service.SaveDraft(ctx, final); !errors.Is(err, ErrDraftConflict) {
			t.Fatalf("closing a stale tab revived a discarded draft: %v", err)
		}
	}
}

func TestDraftDownloadOnlySignsConfirmedInputsAndPublishedOutputs(t *testing.T) {
	s := testSession(newTestStore(t))
	projectID, extractID, discardedID := uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	confirmed, unconfirmed, removed := uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	output, pending, image, archive := uuid.NewV4(), uuid.NewV4(), uuid.NewV4(), uuid.NewV4()
	if err := s.edit(t.Context(), func(state *ledger, _ bool) error {
		state.Projects = map[uuid.UUID]*project{
			projectID: {
				Mode: Build,
				Assets: map[uuid.UUID]asset{
					confirmed:   {Revision: "confirmed"},
					unconfirmed: {Size: 3},
					removed:     {Revision: "confirmed", Discarded: true},
				},
				BuildOutputs:   map[uuid.UUID]bool{output: true},
				PendingOutputs: map[uuid.UUID]bool{pending: false},
			},
			extractID: {
				Mode: Extract, Archive: archive, Extracted: map[uuid.UUID]File{image: {ID: image}},
			},
			discardedID: {
				Mode: Build, Discarded: true, Assets: map[uuid.UUID]asset{confirmed: {Revision: "confirmed"}},
			},
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name string
		ref  DraftRef
		want error
	}{
		{"confirmed input", DraftRef{Project: projectID, Asset: confirmed, Kind: "input"}, nil},
		{"unconfirmed input", DraftRef{Project: projectID, Asset: unconfirmed, Kind: "input"}, ErrMissing},
		{"discarded input", DraftRef{Project: projectID, Asset: removed, Kind: "input"}, ErrMissing},
		{"build output", DraftRef{Project: projectID, Asset: output, Kind: "output"}, nil},
		{"extracted image", DraftRef{Project: extractID, Asset: image, Kind: "output"}, nil},
		{"extraction archive", DraftRef{Project: extractID, Asset: archive, Kind: "output"}, nil},
		{"pending output", DraftRef{Project: projectID, Asset: pending, Kind: "output"}, ErrMissing},
		{"input requested as output", DraftRef{Project: projectID, Asset: confirmed, Kind: "output"}, ErrMissing},
		{"discarded project", DraftRef{Project: discardedID, Asset: confirmed, Kind: "input"}, ErrMissing},
		{"unknown project", DraftRef{Project: uuid.NewV4(), Asset: confirmed, Kind: "input"}, ErrMissing},
		{"invalid kind", DraftRef{Project: projectID, Asset: confirmed, Kind: "other"}, ErrInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			signed, err := s.DraftDownload(t.Context(), tc.ref)
			if !errors.Is(err, tc.want) {
				t.Fatalf("DraftDownload error = %v, want %v", err, tc.want)
			}
			if tc.want != nil {
				if signed.URL != "" {
					t.Fatal("rejected draft download returned a signed URL")
				}
				return
			}
			projectKey := s.projectKey(tc.ref.Project)
			objectID := tc.ref.Asset
			if tc.ref.Kind == "input" {
				objectID = uuidV5(projectKey, objectID[:])
			}
			assertDownloadPath(t, signed, "/"+tc.ref.Kind+"s/"+projectKey.String()+"/"+objectID.String())
		})
	}
}
