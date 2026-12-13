package upload

import (
	"context"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"
)

const ConversionTimeout = 2 * time.Minute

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
