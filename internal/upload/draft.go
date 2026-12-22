package upload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/storage"
	"golang.org/x/sync/errgroup"
)

const MaxDraftBytes = 192 << 10

var ErrDraftConflict = errors.New("editor draft changed")

// DraftRef identifies a file without carrying a URL or media bytes.
type DraftRef struct {
	Project uuid.UUID `json:"project"`
	Asset   uuid.UUID `json:"asset"`
	Kind    string    `json:"kind"`
}

type DraftDocument struct {
	Version  int             `json:"version"`
	Projects []uuid.UUID     `json:"projects"`
	Refs     []DraftRef      `json:"refs"`
	Editor   json.RawMessage `json:"editor"`
}

type draftRecord struct {
	Revision     uuid.UUID
	Document     *DraftDocument
	Cleanup      []uuid.UUID
	WriteID      uuid.UUID `json:",omitzero"`
	BaseRevision uuid.UUID `json:",omitzero"`
}

type DraftVersion struct {
	Scope    uuid.UUID `json:"scope"`
	Revision uuid.UUID `json:"revision"`
}

type DraftSave struct {
	DraftVersion
	Document   *DraftDocument `json:"document"`
	WriteID    uuid.UUID      `json:"writeId"`
	Supersedes uuid.UUID      `json:"supersedes"`
}

type DraftStatus struct {
	DraftVersion
	Expires  time.Time `json:"expires"`
	Saved    bool      `json:"saved"`
	Deleting bool      `json:"deleting"`
}

type RestoredDraft struct {
	Document  *DraftDocument `json:"document"`
	Available []DraftRef     `json:"available"`
	Discarded []uuid.UUID    `json:"discarded"`
	// Encrypted lists the projects whose inputs the browser has to decrypt.
	Encrypted []uuid.UUID `json:"encrypted"`
}

func (s Service) draftScope() uuid.UUID {
	// The browser can detect cookie rotation without learning its storage ID.
	return uuidV5(uuidNamespaceURL, s.session.ID[:])
}

func (s Service) draftStatus(record draftRecord) DraftStatus {
	return DraftStatus{
		DraftVersion: DraftVersion{Scope: s.draftScope(), Revision: record.Revision},
		Expires:      s.session.Expires, Saved: record.Document != nil, Deleting: len(record.Cleanup) != 0,
	}
}

func (s Service) ReadDraft(ctx context.Context) (DraftStatus, error) {
	if !s.now().Before(s.session.Expires) {
		return DraftStatus{}, ErrSession
	}
	state, err := s.snapshot(ctx)
	if errors.Is(err, storage.ErrNotFound) {
		err = nil
	}
	return s.draftStatus(state.Draft), err
}

func (s Service) checkDraftVersion(state *ledger, version DraftVersion) error {
	if version.Scope != s.draftScope() {
		return ErrSession
	}
	if version.Revision != state.Draft.Revision {
		return ErrDraftConflict
	}
	return nil
}

func (s Service) SaveDraft(ctx context.Context, save DraftSave) (DraftStatus, error) {
	if save.Scope != s.draftScope() {
		return DraftStatus{}, ErrSession
	}
	if save.Document != nil {
		if err := save.Document.validate(); err != nil {
			return DraftStatus{}, err
		}
	}
	if err := s.chargeAccess(ctx, true, draftSaveAccess); err != nil {
		return DraftStatus{}, err
	}
	record := draftRecord{
		Revision: uuid.NewV4(), Document: save.Document, WriteID: save.WriteID, BaseRevision: save.Revision,
	}
	err := s.edit(ctx, func(state *ledger, _ bool) error {
		current := state.Draft
		if len(current.Cleanup) != 0 || !save.canWrite(current) {
			return ErrDraftConflict
		}
		state.Draft = record
		return nil
	})
	return s.draftStatus(record), err
}

func (save DraftSave) canWrite(current draftRecord) bool {
	// A closing page may send its latest snapshot before the earlier save
	// responds. Both use the same base, and only that earlier write may be
	// superseded. A different update or discard remains a conflict.
	return current.Revision == save.Revision ||
		(save.Supersedes != uuid.Nil() && save.Supersedes == current.WriteID &&
			current.BaseRevision == save.Revision)
}

func (d DraftDocument) validate() error {
	if len(d.Editor) > MaxDraftBytes {
		return ErrQuota
	}
	if d.Version != 1 || len(d.Refs) > 3*MaxAssets+3 ||
		(len(d.Projects) > 0 && !validIDs(d.Projects, maxProjects)) ||
		!bytes.HasPrefix(bytes.TrimSpace(d.Editor), []byte("{")) || !json.Valid(d.Editor) {
		return ErrInvalid
	}
	seen := make(map[DraftRef]bool, len(d.Refs))
	for _, ref := range d.Refs {
		if ref.Project == uuid.Nil() || ref.Asset == uuid.Nil() || (ref.Kind != "input" && ref.Kind != "output") || seen[ref] {
			return ErrInvalid
		}
		seen[ref] = true
	}
	return nil
}

// RestoreDraft verifies object presence and picks up completed PUTs whose
// browsers exited before confirming the upload.
func (s Service) RestoreDraft(ctx context.Context, version DraftVersion) (RestoredDraft, error) {
	if version.Scope != s.draftScope() {
		return RestoredDraft{}, ErrSession
	}
	if err := s.access(ctx, false); err != nil {
		return RestoredDraft{}, err
	}
	state, err := s.snapshot(ctx)
	if err != nil {
		return RestoredDraft{}, err
	}
	if err := s.checkDraftVersion(&state, version); err != nil {
		return RestoredDraft{}, err
	}
	document := state.Draft.Document
	if document == nil {
		return RestoredDraft{}, ErrMissing
	}
	tags, err := s.checkDraftObjects(ctx, &state, document.Refs)
	if err != nil {
		return RestoredDraft{}, err
	}
	available := make([]DraftRef, 0, len(document.Refs))
	discarded, encrypted := make([]uuid.UUID, 0), make([]uuid.UUID, 0)
	err = s.edit(ctx, func(current *ledger, _ bool) error {
		if err := s.checkDraftVersion(current, version); err != nil {
			return err
		}
		available = available[:0]
		discarded, encrypted = discarded[:0], encrypted[:0]
		for _, id := range document.Projects {
			if p := current.Projects[id]; p != nil && p.Discarded {
				discarded = append(discarded, id)
			}
		}
		for i, ref := range document.Refs {
			if tags[i] == "" {
				continue
			}
			p, err := s.project(current, ref.Project, "", false)
			if err != nil {
				continue
			}
			if ref.Kind == "input" {
				a := p.Assets[ref.Asset]
				if a.Discarded || a.Size == 0 || (a.Revision != "" && a.Revision != tags[i]) {
					continue
				}
				if p.Mode.encrypted() && !slices.Contains(encrypted, ref.Project) {
					// Report a missing key instead of listing the files as gone,
					// which would make the browser discard them.
					if _, err := s.encryptionKey(p.Mode, ref.Project); err != nil {
						return err
					}
					encrypted = append(encrypted, ref.Project)
				}
				a.Revision = tags[i]
				p.Assets[ref.Asset] = a
			} else if !p.hasOutput(ref.Asset) {
				continue
			}
			available = append(available, ref)
		}
		return nil
	})
	return RestoredDraft{Document: document, Available: available, Discarded: discarded, Encrypted: encrypted}, err
}

func (s Service) checkDraftObjects(ctx context.Context, state *ledger, refs []DraftRef) ([]string, error) {
	tags := make([]string, len(refs))
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(min(8, config.Workers()))
	for i, ref := range refs {
		p, err := s.project(state, ref.Project, "", false)
		if err != nil {
			continue
		}
		a := p.Assets[ref.Asset]
		if ref.Kind == "input" && (a.Size == 0 || a.Discarded) || ref.Kind == "output" && !p.hasOutput(ref.Asset) {
			continue
		}
		group.Go(func() error {
			keyFor := s.outputKey
			if ref.Kind == "input" {
				keyFor = s.inputKey
			}
			key, err := keyFor(ref.Project, ref.Asset)
			if err != nil {
				return err
			}
			object, err := s.store.Stat(groupCtx, key)
			if errors.Is(err, storage.ErrNotFound) {
				return nil
			}
			if err == nil && object.Size > 0 &&
				(ref.Kind == "output" || object.Size == a.Size && (a.Revision == "" || a.Revision == object.Revision)) {
				tags[i] = object.Revision
			}
			return err
		})
	}
	return tags, group.Wait()
}

func (p *project) hasOutput(id uuid.UUID) bool {
	_, image := p.Extracted[id]
	return image || p.Archive == id || p.BuildOutputs[id]
}

// DraftDownload signs a new URL only for a confirmed asset in a live project.
// Regular extraction downloads continue to use their existing authorization.
func (s Service) DraftDownload(ctx context.Context, ref DraftRef) (storage.SignedRequest, error) {
	state, err := s.snapshot(ctx)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	p, err := s.project(&state, ref.Project, "", false)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	keyFor := s.outputKey
	switch ref.Kind {
	case "input":
		a := p.Assets[ref.Asset]
		if a.Revision == "" || a.Discarded {
			return storage.SignedRequest{}, ErrMissing
		}
		keyFor = s.inputKey
	case "output":
		if !p.hasOutput(ref.Asset) {
			return storage.SignedRequest{}, ErrMissing
		}
	default:
		return storage.SignedRequest{}, ErrInvalid
	}
	key, err := keyFor(ref.Project, ref.Asset)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	return s.store.PresignGet(ctx, key)
}

// DiscardDraft changes the revision and removes the document before cleaning
// projects. The cleanup list survives an interrupted response or a reload.
func (s Service) DiscardDraft(ctx context.Context, version DraftVersion) (DraftStatus, error) {
	if version.Scope != s.draftScope() {
		return DraftStatus{}, ErrSession
	}
	revision := uuid.NewV4()
	var record draftRecord
	err := s.edit(ctx, func(state *ledger, missing bool) error {
		if err := s.checkDraftVersion(state, version); err != nil {
			return err
		}
		if missing || (state.Draft.Document == nil && len(state.Draft.Cleanup) == 0) {
			return ErrMissing
		}
		record = state.Draft
		if record.Document != nil {
			record = draftRecord{Revision: revision, Cleanup: record.Document.Projects}
			for _, id := range record.Cleanup {
				p := state.Projects[id]
				if p == nil {
					p = &project{Assets: make(map[uuid.UUID]asset)}
					state.Projects[id] = p
				}
				p.revoke()
			}
			state.Draft = record
		}
		return nil
	})
	if err != nil {
		return DraftStatus{}, err
	}
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(2)
	for _, project := range record.Cleanup {
		group.Go(func() error {
			if err := s.Discard(groupCtx, project, nil); err != nil {
				return err
			}
			return s.edit(groupCtx, func(state *ledger, _ bool) error {
				if state.Draft.Revision == record.Revision {
					state.Draft.Cleanup = removeProject(state.Draft.Cleanup, project)
				}
				return nil
			})
		})
	}
	if err := group.Wait(); err != nil {
		return DraftStatus{}, err
	}
	record.Cleanup = nil
	return s.draftStatus(record), nil
}

func removeProject(projects []uuid.UUID, remove uuid.UUID) []uuid.UUID {
	kept := projects[:0]
	for _, id := range projects {
		if id != remove {
			kept = append(kept, id)
		}
	}
	return kept
}
