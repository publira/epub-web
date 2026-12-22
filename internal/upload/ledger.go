package upload

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"strconv"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/storage"
)

const (
	// admissionShard bounds the sessions one admission manifest records, so a
	// large allowance stays under storage.MaxManifestBytes and spreads the
	// conditional writes of new sessions over several objects.
	admissionShard = 1024
	// updateAttempts and the backoff bound the conditional-write retries of a
	// contended manifest.
	updateAttempts = 12
	minBackoff     = 5 * time.Millisecond
	maxBackoff     = 250 * time.Millisecond
)

const (
	MaxBatch       = 16
	MaxAssets      = 256
	maxProjectSize = 256 << 20
	maxTotalSize   = 1 << 30
	maxTotalAssets = 512
	maxProjects    = 24
	maxAttempts    = 8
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
	// client is an opaque name for the client address that opens the session,
	// or empty when the address is unknown.
	client string
	now    func() time.Time
}

// New serves a session. client names the client address for the per-client
// admission allowance; an empty client is charged to the deployment only.
func New(store storage.Backend, session Session, client string) Service {
	return Service{store: store, session: session, client: client, now: time.Now}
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
	Name string
	// Size is that of the stored object, which exceeds the file's by the
	// envelope of an encrypted input.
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
// A conflict backs off for a jittered, growing delay, so writers that collide
// on a busy manifest spread out instead of retrying in lockstep.
func update[T any](ctx context.Context, store storage.Backend, key storage.Key,
	change func(*T, bool) error,
) error {
	for attempt := range updateAttempts {
		if attempt > 0 {
			if err := backoff(ctx, attempt); err != nil {
				return err
			}
		}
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

// backoff waits a random delay of up to minBackoff doubled for each earlier
// retry, capped at maxBackoff.
func backoff(ctx context.Context, attempt int) error {
	limit := min(minBackoff<<(attempt-1), maxBackoff)
	timer := time.NewTimer(rand.N(limit) + 1)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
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

// admit charges a new session to the hourly admissions of its client and of
// the deployment. Each session can reserve at most one GiB, so bounding new
// sessions bounds total reservations even when clients clear cookies to evade
// their quota. The client allowance is charged first, so a client past its own
// allowance cannot spend the deployment's.
func (s Service) admit(ctx context.Context) error {
	hour := s.now().Truncate(time.Hour)
	window := hour.Format(time.RFC3339)
	if limit := config.MaxUploadSessionsPerClient(); s.client != "" && limit > 0 {
		if err := s.admitTo(ctx, hour, "epub-web-upload-client-"+s.client+"-"+window, limit); err != nil {
			return err
		}
	}
	limit := config.MaxUploadSessions()
	if limit == 0 {
		return nil
	}
	// Spread the allowance over shards by session ID. The first shard keeps
	// the name of the former single counter, so replicas of both versions
	// share it during a rolling upgrade.
	shards := (limit + admissionShard - 1) / admissionShard
	shard := int(binary.BigEndian.Uint32(s.session.ID[:4]) % uint32(shards))
	name := "epub-web-upload-" + window
	if shard > 0 {
		name += "-" + strconv.Itoa(shard)
	}
	capacity := limit / shards
	if shard < limit%shards {
		capacity++
	}
	return s.admitTo(ctx, hour, name, capacity)
}

// admitTo records the session in the named admission manifest of the hour,
// unless it already holds limit other sessions.
func (s Service) admitTo(ctx context.Context, hour time.Time, name string, limit int) error {
	id := uuidV5(uuidNamespaceOID, []byte(name))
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
		if len(*admitted) >= limit {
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
	assetKey := uuidV5(projectKey, assetID[:])
	return s.store.Key(storage.Input, projectKey, assetKey, s.session.Expires)
}

func (s Service) outputKey(projectID, objectID uuid.UUID) (storage.Key, error) {
	return s.store.Key(storage.Output, s.projectKey(projectID), objectID, s.session.Expires)
}

func (s Service) projectKey(id uuid.UUID) uuid.UUID {
	return uuidV5(s.session.ID, id[:])
}

func (s Service) project(state *ledger, id uuid.UUID, mode Mode, create bool) (*project, error) {
	p := state.Projects[id]
	if create && (p == nil || p.Mode == "") {
		if p != nil && p.Discarded {
			return nil, ErrMissing
		}
		recorded, err := recordedMode(mode)
		if err != nil {
			return nil, err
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
		p.Mode = recorded
		// No PUTs have been issued for this project yet.
		p.PutExpires = now
	}
	if p == nil || p.Discarded || !p.Mode.recognized() || (mode != "" && p.Mode.purpose() != mode) {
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
