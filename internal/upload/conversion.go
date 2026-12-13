package upload

import (
	"context"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/storage"
)

const ConversionTimeout = 2 * time.Minute

// Splitting a landscape image can produce more bytes than the uploaded image.
const MaxBuildOutputBytes = 2 * maxProjectSize

type Input struct {
	Name string
	Size int64
	id   uuid.UUID
	etag string
}

type Conversion struct {
	service   Service
	projectID uuid.UUID
	lease     uuid.UUID
	Inputs    []Input
}

// Begin takes an exclusive lease and snapshots the ordered confirmed inputs.
// A failed conversion can be retried, including after a process restart.
func (s Service) Begin(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID, mode Mode) (Conversion, error) {
	if projectID == uuid.Nil || !validIDs(ids, MaxAssets) {
		return Conversion{}, ErrInvalid
	}
	if err := allowedCount(mode, len(ids)); err != nil {
		return Conversion{}, err
	}
	if err := s.access(ctx, false); err != nil {
		return Conversion{}, err
	}
	lease, err := uuid.NewRandom()
	if err != nil {
		return Conversion{}, err
	}
	inputs := make([]Input, len(ids))
	err = s.edit(ctx, func(state *ledger, _ bool) error {
		p, err := s.project(state, projectID, mode, false)
		if err != nil {
			return err
		}
		now := s.now()
		if now.Before(p.LeaseEnd) {
			return ErrBusy
		}
		var total int64
		for i, id := range ids {
			a, ok := p.Assets[id]
			if !ok || a.Discarded {
				return ErrMissing
			}
			if a.ETag == "" {
				return ErrPending
			}
			if err := allowedFile(mode, a.Size); err != nil {
				return err
			}
			total += a.Size
			inputs[i] = Input{Name: a.Name, Size: a.Size, id: id, etag: a.ETag}
		}
		if err := allowedTotal(total); err != nil {
			return err
		}
		p.Lease, p.LeaseEnd = lease, now.Add(ConversionTimeout+10*time.Second)
		return nil
	})
	return Conversion{service: s, projectID: projectID, lease: lease, Inputs: inputs}, err
}

func (c Conversion) End(ctx context.Context) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	_ = c.service.edit(ctx, func(state *ledger, _ bool) error {
		p := state.Projects[c.projectID]
		if p == nil || p.Lease != c.lease {
			return ErrMissing
		}
		p.Lease, p.LeaseEnd = uuid.Nil, time.Time{}
		return nil
	})
}

// Copy verifies the entire bounded download before handing it to EPUB or image
// decoders. Only the ETag and size recorded on confirmation are accepted.
func (c Conversion) Copy(ctx context.Context, w io.Writer, input Input) error {
	key, err := c.service.inputKey(c.projectID, input.id)
	if err != nil {
		return err
	}
	body, err := c.service.store.OpenMatching(ctx, key, input.etag)
	if err != nil {
		return err
	}
	defer func() { _ = body.Close() }()
	n, err := io.Copy(w, io.LimitReader(body, input.Size+1))
	if err != nil {
		return err
	}
	if n != input.Size {
		return fmt.Errorf("%w: confirmed object has a different size", ErrPending)
	}
	return nil
}

// WriteBuild publishes a complete EPUB at a fresh, session-scoped key. Return
// a signed URL only after the write is complete.
func (c Conversion) WriteBuild(ctx context.Context, disposition string, produce func(io.Writer) error) (storage.SignedRequest, error) {
	projectKey := uuid.NewSHA1(c.service.session.ID, c.projectID[:])
	key, err := c.service.store.Key(storage.Output, projectKey, c.lease, c.service.session.Expires)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	options := storage.WriteOptions{
		ContentType:        "application/epub+zip",
		ContentDisposition: disposition,
		MaxBytes:           MaxBuildOutputBytes,
	}
	err = c.service.store.Write(ctx, key, options, func(w io.Writer) error {
		output := &countingWriter{Writer: w}
		if err := produce(output); err != nil {
			return err
		}
		return c.service.edit(ctx, func(state *ledger, _ bool) error {
			p, err := c.service.project(state, c.projectID, Build, false)
			if err != nil {
				return err
			}
			if p.Lease != c.lease || !c.service.now().Before(p.LeaseEnd) {
				return ErrBusy
			}
			if output.size > maxTotalSize-state.OutputBytes {
				return ErrQuota
			}
			// Keep the reservation if publication is attempted and its
			// result is lost. The object may exist until lifecycle cleanup.
			state.OutputBytes += output.size
			return nil
		})
	})
	if errors.Is(err, storage.ErrObjectTooLarge) {
		return storage.SignedRequest{}, ErrQuota
	}
	if err != nil {
		return storage.SignedRequest{}, err
	}
	return c.service.store.PresignGet(ctx, key)
}

type countingWriter struct {
	io.Writer
	size int64
}

func (w *countingWriter) Write(p []byte) (int, error) {
	n, err := w.Writer.Write(p)
	w.size += int64(n)
	return n, err
}
