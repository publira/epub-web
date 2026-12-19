package upload

import (
	"testing"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/storage"
)

func TestUUIDv5StorageCompatibility(t *testing.T) {
	store := newTestStore(t)
	s := testSession(store)
	s.session.ID = uuid.MustParse("f81d4fae-7dec-41d0-a765-00a0c91e6bf6")
	project := uuid.MustParse("67e55044-10b1-426f-9247-bb680e5fe0c8")
	asset := uuid.MustParse("9f764798-f695-4d81-8278-575308d7024f")

	// These are the UUIDs produced by the previous implementation for these inputs.
	const wantScope = "0338ec5d-7679-5da5-9714-437acfaad4b6"
	if got := s.draftScope().String(); got != wantScope {
		t.Errorf("draft scope = %s, want %s", got, wantScope)
	}
	wantProject := uuid.MustParse("ba8facce-a4d7-5e12-bd2d-34fcf1068947")
	if got := s.projectKey(project); got != wantProject {
		t.Errorf("project key = %s, want %s", got, wantProject)
	}
	wantAsset := uuid.MustParse("20f4983a-0e1f-5da1-84d1-11ffca9e61f7")
	wantInput, err := store.Key(storage.Input, wantProject, wantAsset, s.session.Expires)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := s.inputKey(project, asset); err != nil || got != wantInput {
		t.Errorf("input key = %+v, %v, want %+v", got, err, wantInput)
	}

	hour := s.now().Truncate(time.Hour)
	const admissionName = "epub-web-upload-client-192.0.2.1-2026-12-19T12:00:00Z"
	if err := s.admitTo(t.Context(), hour, admissionName, 1); err != nil {
		t.Fatal(err)
	}
	wantAdmission := uuid.MustParse("406714aa-54dc-5a0a-bf00-eb89921315dc")
	key, err := store.Key(storage.Manifest, wantAdmission, wantAdmission, hour.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	const wantManifest = `["f81d4fae-7dec-41d0-a765-00a0c91e6bf6"]` + "\n"
	if data, _, err := store.ReadManifest(t.Context(), key); err != nil || string(data) != wantManifest {
		t.Errorf("admission manifest at %s = %q, %v, want %q", wantAdmission, data, err, wantManifest)
	}
}
