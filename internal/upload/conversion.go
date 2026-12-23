package upload

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/storage"
)

const ConversionTimeout = 2 * time.Minute

type Input struct {
	Name string
	// Size is that of the file, without the envelope of an encrypted object.
	Size     int64
	key      storage.Key
	revision string
	envelope *envelope
}

type Conversion struct {
	service   Service
	projectID uuid.UUID
	lease     uuid.UUID
	mode      Mode
	Inputs    []Input
}

// Begin takes an exclusive lease and snapshots the ordered confirmed inputs.
// A failed conversion can be retried, including after a process restart.
func (s Service) Begin(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID, mode Mode) (Conversion, error) {
	return s.begin(ctx, projectID, ids, mode, nil, false)
}

// BeginBuild resolves uploaded and extracted inputs in the same session.
func (s Service) BeginBuild(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID, sources map[uuid.UUID]uuid.UUID) (Conversion, error) {
	return s.begin(ctx, projectID, ids, Build, sources, false)
}

// BeginSelection locks an extracted project while a subset is packaged.
func (s Service) BeginSelection(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID) (Conversion, error) {
	return s.begin(ctx, projectID, ids, Extract, nil, true)
}

func (s Service) begin(ctx context.Context, projectID uuid.UUID, ids []uuid.UUID, mode Mode, sources map[uuid.UUID]uuid.UUID, selection bool) (Conversion, error) {
	if projectID == uuid.Nil() || !validIDs(ids, MaxAssets) || len(sources) > len(ids) {
		return Conversion{}, ErrInvalid
	}
	if !selection {
		if err := allowedCount(mode, len(ids)); err != nil {
			return Conversion{}, err
		}
	}
	if err := s.access(ctx, false); err != nil {
		return Conversion{}, err
	}
	lease := uuid.NewV4()
	inputs := make([]Input, len(ids))
	err := s.edit(ctx, func(state *ledger, _ bool) error {
		p, err := s.project(state, projectID, mode, len(sources) == len(ids))
		if err != nil {
			return err
		}
		now := s.now()
		if now.Before(p.LeaseEnd) {
			return ErrBusy
		}
		var key []byte
		if len(sources) < len(ids) {
			key, err = s.encryptionKey(p.Mode, projectID)
			if err != nil {
				return err
			}
		}
		var total int64
		resolved := 0
		for i, id := range ids {
			source, borrowed := sources[id]
			project := p
			if borrowed {
				project, err = s.project(state, source, Extract, false)
				if err != nil {
					return err
				}
				resolved++
			}
			if borrowed || selection {
				f, ok := project.Extracted[id]
				if !ok {
					return ErrMissing
				}
				if borrowed {
					if err := allowedFile(Build, f.Size); err != nil {
						return err
					}
				}
				if selection {
					source = projectID
				}
				key, err := s.outputKey(source, id)
				if err != nil {
					return err
				}
				inputs[i] = Input{Name: f.Name, Size: f.Size, key: key}
				total += f.Size
				continue
			}
			a, ok := p.Assets[id]
			if !ok || a.Discarded {
				return ErrMissing
			}
			if a.Revision == "" {
				return ErrPending
			}
			size := a.Size - p.Mode.overhead()
			if err := allowedFile(mode, size); err != nil {
				return err
			}
			objectKey, err := s.inputKey(projectID, id)
			if err != nil {
				return err
			}
			total += size
			inputs[i] = Input{Name: a.Name, Size: size, key: objectKey, revision: a.Revision}
			if key != nil {
				inputs[i].envelope = &envelope{key: key, project: projectID, asset: id}
			}
		}
		if resolved != len(sources) {
			return ErrInvalid
		}
		if !selection {
			if err := allowedTotal(total, total); err != nil {
				return err
			}
		}
		if limit := config.MaxConversionScratchBytes(); limit > 0 && total > limit {
			return ErrQuota
		}
		p.Lease, p.LeaseEnd = lease, now.Add(ConversionTimeout+10*time.Second)
		return nil
	})
	return Conversion{service: s, projectID: projectID, lease: lease, mode: mode, Inputs: inputs}, err
}

func (c Conversion) End(ctx context.Context) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	_ = c.service.edit(ctx, func(state *ledger, _ bool) error {
		p := state.Projects[c.projectID]
		if p == nil || p.Lease != c.lease {
			return ErrMissing
		}
		p.Lease, p.LeaseEnd = uuid.Nil(), time.Time{}
		return nil
	})
}

// Copy verifies the entire bounded download before handing it to EPUB or image
// decoders. Only the revision and size recorded on confirmation are accepted.
func (c Conversion) Copy(ctx context.Context, w io.Writer, input Input) error {
	if input.envelope == nil {
		return c.download(ctx, w, input, input.Size)
	}
	// GCM releases nothing until the whole image is authenticated. Decrypting
	// in place keeps one buffer, bounded by the image size, per conversion.
	size := input.Size + int64(envelopeOverhead)
	sealed := bytes.NewBuffer(make([]byte, 0, size+bytes.MinRead))
	if err := c.download(ctx, sealed, input, size); err != nil {
		return err
	}
	plain, err := input.envelope.open(sealed.Bytes())
	if err != nil {
		return err
	}
	_, err = w.Write(plain)
	return err
}

// download copies an object only if it holds exactly size bytes.
func (c Conversion) download(ctx context.Context, w io.Writer, input Input, size int64) error {
	body, err := c.service.store.OpenMatching(ctx, input.key, input.revision)
	if err != nil {
		return err
	}
	defer func() { _ = body.Close() }()
	n, err := io.Copy(w, io.LimitReader(body, size))
	if err != nil {
		return err
	}
	if n == size {
		// Check for trailing data without writing past the confirmed size.
		extra, err := io.Copy(io.Discard, io.LimitReader(body, 1))
		if err != nil {
			return err
		}
		n += extra
	}
	if n != size {
		return fmt.Errorf("%w: confirmed object has a different size", ErrPending)
	}
	return nil
}

type ArchiveDownload struct {
	storage.SignedRequest
	Size int64
	ID   uuid.UUID
}

// WriteBuild publishes a complete EPUB at a fresh, session-scoped key. Return
// a signed URL only after the write is complete.
func (c Conversion) WriteBuild(ctx context.Context, disposition string, produce func(io.Writer) error) (ArchiveDownload, error) {
	return c.writeArchive(ctx, storage.WriteOptions{
		ContentType: "application/epub+zip", ContentDisposition: disposition, MaxBytes: config.MaxConversionScratchBytes(),
	}, produce)
}

func (c Conversion) writeArchive(ctx context.Context, options storage.WriteOptions, produce func(io.Writer) error) (ArchiveDownload, error) {
	key, err := c.service.outputKey(c.projectID, c.lease)
	if err != nil {
		return ArchiveDownload{}, err
	}
	var size int64
	err = c.service.store.Write(ctx, key, options, func(w io.Writer) error {
		output := &countingWriter{Writer: w}
		if err := produce(output); err != nil {
			return err
		}
		size = output.size
		return c.updateProject(ctx, func(state *ledger, p *project) error {
			p.trackOutput(c.lease)
			return reserveOutput(state, output.size)
		})
	})
	if errors.Is(err, storage.ErrObjectTooLarge) {
		return ArchiveDownload{}, ErrQuota
	}
	if err != nil {
		return ArchiveDownload{}, err
	}
	if err := c.updateProject(ctx, func(_ *ledger, p *project) error {
		delete(p.PendingOutputs, c.lease)
		if c.mode == Build {
			if p.BuildOutputs == nil {
				p.BuildOutputs = make(map[uuid.UUID]bool)
			}
			p.BuildOutputs[c.lease] = true
		}
		return nil
	}); err != nil {
		return ArchiveDownload{}, err
	}
	signed, err := c.service.store.PresignGet(ctx, key)
	return ArchiveDownload{SignedRequest: signed, Size: size, ID: c.lease}, err
}

// WriteZIP publishes a complete selection or full extraction ZIP.
func (c Conversion) WriteZIP(ctx context.Context, disposition string, produce func(io.Writer) error) (storage.SignedRequest, error) {
	archive, err := c.writeArchive(ctx, storage.WriteOptions{
		ContentType: "application/zip", ContentDisposition: disposition, MaxBytes: config.MaxConversionScratchBytes(),
	}, produce)
	return archive.SignedRequest, err
}

func reserveOutput(state *ledger, size int64) error {
	if size > maxTotalSize-state.OutputBytes {
		return ErrQuota
	}
	// Keep the reservation if publication is attempted and its result is lost.
	state.OutputBytes += size
	return nil
}

func (c Conversion) updateProject(ctx context.Context, change func(*ledger, *project) error) error {
	return c.service.edit(ctx, func(state *ledger, _ bool) error {
		p, err := c.service.project(state, c.projectID, c.mode, false)
		if err != nil {
			return err
		}
		if p.Lease != c.lease || !c.service.now().Before(p.LeaseEnd) {
			return ErrBusy
		}
		return change(state, p)
	})
}

func (p *project) trackOutput(id uuid.UUID) {
	if p.PendingOutputs == nil {
		p.PendingOutputs = make(map[uuid.UUID]bool)
	}
	p.PendingOutputs[id] = false
}

// ReserveImages accounts for every write attempt and records its key before
// any image is published.
func (c Conversion) ReserveImages(ctx context.Context, files []File, size int64) error {
	if limit := config.MaxConversionScratchBytes(); limit > 0 {
		for _, file := range files {
			if file.Size > limit {
				return ErrQuota
			}
		}
	}
	return c.updateProject(ctx, func(state *ledger, p *project) error {
		if len(files) > 2*maxTotalAssets-state.OutputImages {
			return ErrQuota
		}
		state.OutputImages += len(files)
		for _, file := range files {
			p.trackOutput(file.ID)
		}
		return reserveOutput(state, size)
	})
}

func (c Conversion) WriteImage(ctx context.Context, file File, mimeType, disposition string, produce func(io.Writer) error) error {
	key, err := c.service.outputKey(c.projectID, file.ID)
	if err != nil {
		return err
	}
	return c.service.store.Write(ctx, key, storage.WriteOptions{
		ContentType: mimeType, ContentDisposition: disposition, MaxBytes: file.Size,
	}, produce)
}

// PublishExtraction exposes the image and archive references in one ledger edit,
// after storage has accepted every object. An interrupted attempt leaves no refs.
func (c Conversion) PublishExtraction(ctx context.Context, files []File) (uuid.UUID, error) {
	return c.lease, c.updateProject(ctx, func(_ *ledger, p *project) error {
		p.Extracted = make(map[uuid.UUID]File, len(files))
		for _, f := range files {
			p.Extracted[f.ID] = f
			delete(p.PendingOutputs, f.ID)
		}
		p.Archive = c.lease
		return nil
	})
}

func (s Service) ExtractDownload(ctx context.Context, projectID, id uuid.UUID) (storage.SignedRequest, error) {
	state, err := s.snapshot(ctx)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	p, err := s.project(&state, projectID, Extract, false)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	if _, ok := p.Extracted[id]; !ok && p.Archive != id {
		return storage.SignedRequest{}, ErrMissing
	}
	key, err := s.outputKey(projectID, id)
	if err != nil {
		return storage.SignedRequest{}, err
	}
	return s.store.PresignGet(ctx, key)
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
