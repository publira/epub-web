package upload

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"uuid"

	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/storage"
	"golang.org/x/sync/errgroup"
)

type Mode string

const (
	Build   Mode = "build"
	Extract Mode = "extract"
)

type File struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
	Size int64     `json:"size"`
}

type Grant struct {
	ID      uuid.UUID   `json:"id"`
	URL     string      `json:"url,omitempty"`
	Headers http.Header `json:"headers,omitempty"`
	// Encryption is the envelope version the PUT body must use. The signed
	// length already includes the envelope.
	Encryption int `json:"encryption,omitempty"`
}

func validIDs(ids []uuid.UUID, maxCount int) bool {
	if len(ids) == 0 || len(ids) > maxCount {
		return false
	}
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if id == uuid.Nil() || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

func allowedCount(mode Mode, count int) error {
	if mode == Extract && count != 1 {
		return ErrInvalid
	}
	if maxPages := config.MaxPages(); mode == Build && maxPages > 0 && count > maxPages {
		return ErrPages
	}
	if count > MaxAssets {
		return ErrQuota
	}
	return nil
}

func allowedFile(mode Mode, size int64) error {
	if size <= 0 {
		return ErrInvalid
	}
	if maxAsset := config.MaxAssetBytes(); mode == Build && maxAsset > 0 && size > maxAsset {
		return ErrAssetSize
	}
	return nil
}

// allowedTotal applies the configured limit to the files themselves and the
// storage allowance to the objects that hold them.
func allowedTotal(size, stored int64) error {
	if maxSize := config.MaxUploadSize(); maxSize > 0 && size > maxSize {
		return ErrTotalSize
	}
	if stored > maxProjectSize {
		return ErrQuota
	}
	return nil
}

// Sign reserves bytes before minting a URL. Repeating a request for the same
// file references the same immutable object and spends another signing attempt.
func (s Service) Sign(ctx context.Context, projectID uuid.UUID, mode Mode, files []File) ([]Grant, error) {
	ids := make([]uuid.UUID, len(files))
	for i, file := range files {
		if len(file.Name) > 255 || strings.TrimSpace(file.Name) == "" ||
			strings.ContainsAny(file.Name, "/\\") || strings.ContainsFunc(file.Name, unicode.IsControl) {
			return nil, ErrInvalid
		}
		if err := allowedFile(mode, file.Size); err != nil {
			return nil, err
		}
		// Bound arithmetic on declarations even when a configured limit is zero.
		if err := allowedTotal(file.Size, file.Size); err != nil {
			return nil, err
		}
		ids[i] = file.ID
	}
	if projectID == uuid.Nil() || (mode != Build && mode != Extract) || !validIDs(ids, MaxBatch) {
		return nil, ErrInvalid
	}
	return s.grant(ctx, projectID, mode, ids, files)
}

func (s Service) Renew(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) ([]Grant, error) {
	if projectID == uuid.Nil() || !validIDs(ids, MaxBatch) {
		return nil, ErrInvalid
	}
	return s.grant(ctx, projectID, "", ids, nil)
}

func (s Service) grant(ctx context.Context, projectID uuid.UUID, mode Mode, ids []uuid.UUID, files []File) ([]Grant, error) {
	if err := s.access(ctx, mode != ""); err != nil {
		return nil, err
	}
	assets := make([]asset, len(ids))
	var putDeadline time.Time
	encryption := 0
	err := s.edit(ctx, func(state *ledger, _ bool) error {
		p, err := s.project(state, projectID, mode, mode != "")
		if err != nil {
			return err
		}
		// Refuse an upload that this deployment could not decrypt afterwards.
		if _, err := s.encryptionKey(p.Mode, projectID); err != nil {
			return err
		}
		encryption = 0
		if p.Mode.encrypted() {
			encryption = inputEncryptionVersion
		}
		overhead := p.Mode.overhead()
		// Leave time for the manifest write and signing. Every URL is capped
		// at this deadline, including a grant racing with project discard.
		putDeadline = minTime(s.session.Expires, s.now().Add(s.store.PresignTTL()+time.Minute).Truncate(time.Second))
		for i, id := range ids {
			a, exists := p.Assets[id]
			if a.Discarded || (!exists && mode == "") {
				return ErrMissing
			}
			if !exists {
				file := files[i]
				a = asset{Name: file.Name, Size: file.Size + overhead}
				state.Assets++
				state.Bytes += a.Size
			}
			if mode != "" && (files[i].Size+overhead != a.Size || files[i].Name != a.Name) {
				return ErrInvalid
			}
			if a.Revision == "" {
				if a.Attempts >= maxAttempts {
					return ErrQuota
				}
				a.Attempts++
				if !p.PutExpires.IsZero() && p.PutExpires.Before(putDeadline) {
					p.PutExpires = putDeadline
				}
			}
			p.Assets[id] = a
			assets[i] = a
		}
		if state.Assets > maxTotalAssets || state.Bytes > maxTotalSize {
			return ErrQuota
		}
		count, size, stored := 0, int64(0), int64(0)
		for _, a := range p.Assets {
			if !a.Discarded {
				fileSize := a.Size - overhead
				if err := allowedFile(p.Mode.purpose(), fileSize); err != nil {
					return err
				}
				count++
				size += fileSize
				stored += a.Size
			}
		}
		if err := allowedCount(p.Mode.purpose(), count); err != nil {
			return err
		}
		return allowedTotal(size, stored)
	})
	if err != nil {
		return nil, err
	}
	grants := make([]Grant, len(ids))
	for i, id := range ids {
		grants[i].ID = id
		if assets[i].Revision != "" {
			continue
		}
		key, err := s.inputKey(projectID, id)
		if err != nil {
			return nil, err
		}
		// Fixed MIME type keeps arbitrary user-selected content out of metadata.
		signed, err := s.store.PresignPut(ctx, key.WithDeadline(putDeadline), assets[i].Size, "application/octet-stream")
		if err != nil {
			return nil, err
		}
		grants[i].URL, grants[i].Headers, grants[i].Encryption = signed.URL, signed.Headers, encryption
	}
	return grants, nil
}

// Confirm checks the object's actual size and records its immutable revision.
// Missing or incomplete PUTs remain retryable without affecting other files.
func (s Service) Confirm(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) ([]uuid.UUID, error) {
	if projectID == uuid.Nil() || !validIDs(ids, MaxBatch) {
		return nil, ErrInvalid
	}
	if err := s.access(ctx, false); err != nil {
		return nil, err
	}
	snapshot, err := s.snapshot(ctx)
	if err != nil {
		return nil, err
	}
	p, err := s.project(&snapshot, projectID, "", false)
	if err != nil {
		return nil, err
	}
	tags := make([]string, len(ids))
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(min(MaxBatch, config.Workers()))
	for i, id := range ids {
		a, exists := p.Assets[id]
		if !exists || a.Discarded {
			continue
		}
		if a.Revision != "" {
			tags[i] = a.Revision
			continue
		}
		group.Go(func() error {
			key, err := s.inputKey(projectID, id)
			if err != nil {
				return err
			}
			obj, err := s.store.Stat(groupCtx, key)
			if errors.Is(err, storage.ErrNotFound) {
				return nil
			}
			if err != nil {
				return err
			}
			if obj.Size == a.Size {
				tags[i] = obj.Revision
			}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return nil, err
	}
	confirmed := make([]uuid.UUID, 0, len(ids))
	err = s.edit(ctx, func(state *ledger, _ bool) error {
		p, err := s.project(state, projectID, "", false)
		if err != nil {
			return err
		}
		confirmed = confirmed[:0]
		for i, id := range ids {
			a, exists := p.Assets[id]
			if exists && !a.Discarded && tags[i] != "" {
				if a.Revision == "" {
					a.Revision = tags[i]
					p.Assets[id] = a
				}
				confirmed = append(confirmed, id)
			}
		}
		return nil
	})
	return confirmed, err
}

func (s Service) snapshot(ctx context.Context) (ledger, error) {
	key, err := s.ledgerKey()
	if err != nil {
		return ledger{}, err
	}
	data, _, err := s.store.ReadManifest(ctx, key)
	if err != nil {
		return ledger{}, err
	}
	var state ledger
	err = json.Unmarshal(data, &state)
	return state, err
}
