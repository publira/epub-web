package upload

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/config"
	"golang.org/x/sync/errgroup"
)

// Discard revokes access before contacting the bucket. Retryable cleanup
// state survives a failed storage call or a response lost by the browser.
func (s Service) Discard(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) error {
	if projectID == uuid.Nil || (len(ids) != 0 && !validIDs(ids, MaxBatch)) {
		return ErrInvalid
	}
	if err := s.chargeAccess(ctx, true, cleanupAccess); err != nil {
		return err
	}
	var cleanup project
	if err := s.edit(ctx, func(state *ledger, _ bool) error {
		p := state.Projects[projectID]
		if p == nil {
			p = &project{Assets: make(map[uuid.UUID]asset)}
			state.Projects[projectID] = p
		}
		if len(ids) == 0 {
			p.revoke()
		}
		if !p.Discarded {
			for _, id := range ids {
				a, exists := p.Assets[id]
				if !exists {
					if state.Assets >= maxTotalAssets {
						continue
					}
					state.Assets++
				}
				p.Assets[id] = asset{Discarded: true, Sealed: a.Sealed || !exists}
			}
		}
		cleanup = *p
		return nil
	}); err != nil {
		return err
	}
	if cleanup.Cleaned {
		return nil
	}
	targets := make([]cleanupTarget, 0)
	if cleanup.Discarded {
		ids = nil
		for id := range cleanup.Assets {
			ids = append(ids, id)
		}
		for id, sealed := range cleanup.PendingOutputs {
			if !sealed {
				targets = append(targets, cleanupTarget{id: id, output: true})
			}
		}
	}
	for _, id := range ids {
		if a, exists := cleanup.Assets[id]; exists && !a.Sealed {
			targets = append(targets, cleanupTarget{id: id})
		}
	}
	var outputsErr error
	var group errgroup.Group
	if cleanup.Discarded {
		group.Go(func() error {
			outputsErr = s.store.DeleteOutputs(ctx, s.projectKey(projectID), cleanup.PendingOutputs)
			return nil
		})
	}
	sealErr := s.sealObjects(ctx, projectID, targets)
	_ = group.Wait()
	if err := errors.Join(outputsErr, sealErr); err != nil {
		return err
	}
	if cleanup.Discarded {
		return s.edit(ctx, func(state *ledger, _ bool) error {
			// Keep a tombstone so a delayed sign cannot recreate this ID.
			state.Projects[projectID] = &project{Discarded: true, Cleaned: true}
			return nil
		})
	}
	return nil
}

type cleanupTarget struct {
	id     uuid.UUID
	output bool
}

func (s Service) sealObjects(ctx context.Context, projectID uuid.UUID, targets []cleanupTarget) error {
	var cleanupErr error
	for len(targets) > 0 && ctx.Err() == nil {
		batch := targets[:min(len(targets), MaxBatch)]
		targets = targets[len(batch):]
		results := make([]error, len(batch))
		var group errgroup.Group
		group.SetLimit(min(4, config.Workers()))
		for i, target := range batch {
			group.Go(func() error {
				keyFor := s.inputKey
				if target.output {
					keyFor = s.outputKey
				}
				key, err := keyFor(projectID, target.id)
				if err == nil {
					err = s.store.Seal(ctx, key)
				}
				results[i] = err
				return nil
			})
		}
		_ = group.Wait()
		cleanupErr = errors.Join(cleanupErr, errors.Join(results...))
		if err := s.edit(ctx, func(state *ledger, _ bool) error {
			p := state.Projects[projectID]
			if p.Cleaned {
				return nil
			}
			for i, target := range batch {
				if results[i] != nil {
					continue
				}
				if target.output {
					p.PendingOutputs[target.id] = true
				} else {
					p.Assets[target.id] = asset{Discarded: true, Sealed: true}
				}
			}
			return nil
		}); err != nil {
			return errors.Join(cleanupErr, err)
		}
	}
	return errors.Join(cleanupErr, ctx.Err())
}

func (p *project) revoke() {
	if p.Discarded {
		return
	}
	p.Discarded = true
	p.Extracted = nil
	p.Archive = uuid.Nil
	p.BuildOutputs = nil
	for id, a := range p.Assets {
		p.Assets[id] = asset{Discarded: true, Sealed: a.Sealed}
	}
}
