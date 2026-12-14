package upload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/storage"
)

const (
	MaxBatch       = 16
	MaxAssets      = 256
	maxProjectSize = 256 << 20
	maxTotalSize   = 1 << 30
	maxTotalAssets = 512
	maxProjects    = 24
	maxAttempts    = 8
	maxSessions    = 120
	maxPerMinute   = 240
	maxRequests    = 2400
)

var (
	ErrMissing   = errors.New("upload reference was not found")
	ErrQuota     = errors.New("temporary upload allowance exhausted")
	ErrRate      = errors.New("upload request rate exceeded")
	ErrRequests  = errors.New("upload session request allowance exhausted")
	ErrProjects  = errors.New("upload session project allowance exhausted")
	ErrInvalid   = errors.New("invalid upload request")
	ErrPending   = errors.New("input upload is not confirmed")
	ErrBusy      = errors.New("a conversion is already running for this project")
	ErrPages     = errors.New("upload page limit exceeded")
	ErrAssetSize = errors.New("upload asset size limit exceeded")
	ErrTotalSize = errors.New("upload total size limit exceeded")
)

type Service struct {
	store   storage.Backend
	session Session
	now     func() time.Time
}

func New(store storage.Backend, session Session) Service {
	return Service{store: store, session: session, now: time.Now}
}

type ledger struct {
	Projects       map[uuid.UUID]*project
	Draft          draftRecord `json:",omitzero"`
	Assets         int
	Bytes          int64
	OutputBytes    int64
	OutputImages   int
	Minute         int64
	Requests       int
	Total          int
	DeletionMinute int64
	Deletions      int
	TotalDeletions int
}

type project struct {
	Mode           Mode `json:",omitempty"`
	Discarded      bool
	Assets         map[uuid.UUID]asset
	Lease          uuid.UUID          `json:",omitzero"`
	LeaseEnd       time.Time          `json:",omitzero"`
	PutExpires     time.Time          `json:",omitzero"`
	Extracted      map[uuid.UUID]File `json:",omitempty"`
	Archive        uuid.UUID          `json:",omitzero"`
	BuildOutputs   map[uuid.UUID]bool `json:",omitempty"`
	PendingOutputs map[uuid.UUID]bool `json:",omitempty"`
	Cleaned        bool               `json:",omitempty"`
}

type asset struct {
	Name      string
	Size      int64
	Attempts  int
	Discarded bool
	Revision  string `json:"ETag"`
	Sealed    bool   `json:",omitempty"`
}

func (s Service) ledgerKey() (storage.Key, error) {
	return s.store.Key(storage.Manifest, s.session.ID, s.session.ID, s.session.Expires)
}

// update retries only the side-effect-free manifest change. Conditional writes
// make the quota and draft transitions atomic across requests and replicas.
func update[T any](ctx context.Context, store storage.Backend, key storage.Key,
	change func(*T, bool) error,
) error {
	for range 12 {
		var state T
		data, revision, err := store.ReadManifest(ctx, key)
		missing := errors.Is(err, storage.ErrNotFound)
		if !missing {
			if err != nil {
				return err
			}
			if err := json.Unmarshal(data, &state); err != nil {
				return err
			}
		}
		if err := change(&state, missing); err != nil {
			return err
		}
		var encoded bytes.Buffer
		encoder := json.NewEncoder(&encoded)
		encoder.SetEscapeHTML(false)
		if err := encoder.Encode(state); err != nil {
			return err
		}
		if encoded.Len() > storage.MaxManifestBytes {
			return ErrQuota
		}
		err = store.SaveManifest(ctx, key, revision, encoded.Bytes())
		if !errors.Is(err, storage.ErrManifestConflict) {
			return err
		}
	}
	return ErrBusy
}

func (s Service) edit(ctx context.Context, change func(*ledger, bool) error) error {
	if !s.now().Before(s.session.Expires) {
		return ErrSession
	}
	key, err := s.ledgerKey()
	if err != nil {
		return err
	}
	return update(ctx, s.store, key, change)
}

func (s Service) admit(ctx context.Context) error {
	// Each session can reserve at most one GiB. Bounding new sessions bounds
	// total reservations even when clients clear cookies to evade their quota.
	hour := s.now().Truncate(time.Hour)
	id := uuid.NewSHA1(uuid.NameSpaceOID, []byte("epub-web-upload-"+hour.Format(time.RFC3339)))
	key, err := s.store.Key(storage.Manifest, id, id, minTime(s.session.Expires, hour.Add(time.Hour)))
	if err != nil {
		return err
	}
	return update(ctx, s.store, key, func(admitted *[]uuid.UUID, _ bool) error {
		for _, id := range *admitted {
			if id == s.session.ID {
				return nil
			}
		}
		if len(*admitted) >= maxSessions {
			return ErrRate
		}
		*admitted = append(*admitted, s.session.ID)
		return nil
	})
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// access charges management and conversion requests before making additional
// storage calls. The edge can shed unauthenticated traffic before it reaches S3.
func (s Service) access(ctx context.Context, create bool) error {
	return s.chargeAccess(ctx, create, sessionAccess)
}

type accessKind int

const (
	sessionAccess accessKind = iota
	draftSaveAccess
	cleanupAccess
)

func (s Service) chargeAccess(ctx context.Context, create bool, kind accessKind) error {
	charge := func(state *ledger, missing bool) error {
		if missing {
			return ErrMissing
		}
		minute := s.now().Unix() / 60
		if kind == cleanupAccess {
			if state.TotalDeletions >= maxRequests {
				return ErrRequests
			}
			if state.DeletionMinute < minute {
				state.DeletionMinute, state.Deletions = minute, 0
			}
			if state.Deletions >= 60 {
				return ErrRate
			}
			state.Deletions++
			state.TotalDeletions++
			return nil
		}
		if kind == sessionAccess && state.Total >= maxRequests {
			return ErrRequests
		}
		if state.Minute < minute {
			state.Minute, state.Requests = minute, 0
		}
		if state.Requests >= maxPerMinute {
			return ErrRate
		}
		state.Requests++
		if kind == sessionAccess {
			state.Total++
		}
		return nil
	}
	err := s.edit(ctx, charge)
	if !create || !errors.Is(err, ErrMissing) {
		return err
	}
	if err := s.admit(ctx); err != nil {
		return err
	}
	return s.edit(ctx, func(state *ledger, missing bool) error {
		if missing {
			state.Projects = make(map[uuid.UUID]*project)
		}
		return charge(state, false)
	})
}

func (s Service) inputKey(projectID, assetID uuid.UUID) (storage.Key, error) {
	projectKey := s.projectKey(projectID)
	assetKey := uuid.NewSHA1(projectKey, assetID[:])
	return s.store.Key(storage.Input, projectKey, assetKey, s.session.Expires)
}

func (s Service) outputKey(projectID, objectID uuid.UUID) (storage.Key, error) {
	return s.store.Key(storage.Output, s.projectKey(projectID), objectID, s.session.Expires)
}

func (s Service) projectKey(id uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(s.session.ID, id[:])
}

func (s Service) project(state *ledger, id uuid.UUID, mode Mode, create bool) (*project, error) {
	p := state.Projects[id]
	if create && (p == nil || p.Mode == "") {
		if p != nil && p.Discarded {
			return nil, ErrMissing
		}
		now := s.now()
		active := 0
		for _, existing := range state.Projects {
			if existing.usesSlot(now) {
				active++
			}
		}
		if active >= maxProjects {
			return nil, ErrProjects
		}
		if p == nil {
			p = &project{Assets: make(map[uuid.UUID]asset)}
			state.Projects[id] = p
		}
		p.Mode = mode
		// No PUTs have been issued for this project yet.
		p.PutExpires = now
	}
	if p == nil || p.Discarded || (mode != "" && p.Mode != mode) {
		return nil, ErrMissing
	}
	return p, nil
}

func (p *project) usesSlot(now time.Time) bool {
	// Older manifests lack a deadline. Cleanup can free their slots even
	// when the expiry of their last signed URL is unknown.
	return p.Mode != "" && !p.Cleaned &&
		(!p.Discarded || p.PutExpires.IsZero() || now.Before(p.PutExpires) || now.Before(p.LeaseEnd))
}
