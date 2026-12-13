package upload

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"

	"github.com/google/uuid"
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
}

func validIDs(ids []uuid.UUID, maxCount int) bool {
	if len(ids) == 0 || len(ids) > maxCount {
		return false
	}
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if id == uuid.Nil || seen[id] {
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

func allowedTotal(size int64) error {
	if maxSize := config.MaxUploadSize(); maxSize > 0 && size > maxSize {
		return ErrTotalSize
	}
	if size > maxProjectSize {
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
		if err := allowedTotal(file.Size); err != nil {
			return nil, err
		}
		ids[i] = file.ID
	}
	if projectID == uuid.Nil || (mode != Build && mode != Extract) || !validIDs(ids, MaxBatch) {
		return nil, ErrInvalid
	}
	return s.grant(ctx, projectID, mode, ids, files)
}

func (s Service) Renew(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) ([]Grant, error) {
	if projectID == uuid.Nil || !validIDs(ids, MaxBatch) {
		return nil, ErrInvalid
	}
	return s.grant(ctx, projectID, "", ids, nil)
}

func (s Service) grant(ctx context.Context, projectID uuid.UUID, mode Mode, ids []uuid.UUID, files []File) ([]Grant, error) {
	if err := s.access(ctx, mode != ""); err != nil {
		return nil, err
	}
	assets := make([]asset, len(ids))
	err := s.edit(ctx, func(state *ledger, _ bool) error {
		p, err := s.project(state, projectID, mode, mode != "")
		if err != nil {
			return err
		}
		for i, id := range ids {
			a, exists := p.Assets[id]
			if a.Discarded || (!exists && mode == "") {
				return ErrMissing
			}
			if !exists {
				file := files[i]
				a = asset{Name: file.Name, Size: file.Size}
				state.Assets++
				state.Bytes += a.Size
			}
			if mode != "" && (files[i].Size != a.Size || files[i].Name != a.Name) {
				return ErrInvalid
			}
			if a.ETag == "" {
				if a.Attempts >= maxAttempts {
					return ErrQuota
				}
				a.Attempts++
			}
			p.Assets[id] = a
			assets[i] = a
		}
		if state.Assets > maxTotalAssets || state.Bytes > maxTotalSize {
			return ErrQuota
		}
		count, size := 0, int64(0)
		for _, a := range p.Assets {
			if !a.Discarded {
				if err := allowedFile(p.Mode, a.Size); err != nil {
					return err
				}
				count++
				size += a.Size
			}
		}
		if err := allowedCount(p.Mode, count); err != nil {
			return err
		}
		return allowedTotal(size)
	})
	if err != nil {
		return nil, err
	}
	grants := make([]Grant, len(ids))
	for i, id := range ids {
		grants[i].ID = id
		if assets[i].ETag != "" {
			continue
		}
		key, err := s.inputKey(projectID, id)
		if err != nil {
			return nil, err
		}
		// Fixed MIME type keeps arbitrary user-selected content out of metadata.
		signed, err := s.store.PresignPut(ctx, key, assets[i].Size, "application/octet-stream")
		if err != nil {
			return nil, err
		}
		grants[i].URL, grants[i].Headers = signed.URL, signed.Headers
	}
	return grants, nil
}

// Confirm checks the object's actual size and records its immutable revision.
// Missing or incomplete PUTs remain retryable without affecting other files.
func (s Service) Confirm(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) ([]uuid.UUID, error) {
	if projectID == uuid.Nil || !validIDs(ids, MaxBatch) {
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
		if a.ETag != "" {
			tags[i] = a.ETag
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
				tags[i] = obj.ETag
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
				if a.ETag == "" {
					a.ETag = tags[i]
					p.Assets[id] = a
				}
				confirmed = append(confirmed, id)
			}
		}
		return nil
	})
	return confirmed, err
}

func (s Service) Discard(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) error {
	if projectID == uuid.Nil || (len(ids) != 0 && !validIDs(ids, MaxBatch)) {
		return ErrInvalid
	}
	if err := s.access(ctx, true); err != nil {
		return err
	}
	return s.edit(ctx, func(state *ledger, _ bool) error {
		p := state.Projects[projectID]
		if p == nil {
			if len(state.Projects) >= maxProjects {
				return ErrQuota
			}
			p = &project{Assets: make(map[uuid.UUID]asset)}
			state.Projects[projectID] = p
		}
		if p.Discarded {
			return nil
		}
		// Keep objects and byte reservations until the bucket lifecycle runs.
		// Deleting an object could let an outstanding PUT recreate it.
		if len(ids) == 0 {
			p.Discarded = true
			p.Assets = nil
			p.Extracted = nil
			p.Archive = uuid.Nil
			return nil
		}
		for _, id := range ids {
			if _, exists := p.Assets[id]; !exists {
				if state.Assets >= maxTotalAssets {
					return ErrQuota
				}
				state.Assets++
			}
			p.Assets[id] = asset{Discarded: true}
		}
		return nil
	})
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
