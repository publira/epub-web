package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sync"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/build"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/publication"
	"github.com/publira/epub-web/internal/upload"
)

// conversions counts active conversions across every transport. Requests
// only acquire a slot after reading the body.
var conversions struct {
	sync.Mutex
	active int64
}

// conversionRetryAfter is the Retry-After value, in seconds, sent when every
// conversion slot is taken.
const conversionRetryAfter = "5"

// maxObjectConversionJSON is the largest JSON body any storage-backed
// conversion accepts; each handler applies its own, tighter limit.
const maxObjectConversionJSON = (80 << 10) + publication.MaxChapterJSON

var errConversionBusy = errors.New("every conversion slot is in use")

type objectInput struct {
	reader *io.SectionReader
	info   upload.Input
}

// acquireConversionSlot takes a conversion slot without waiting. When none is
// free it answers 503 with Retry-After and reports false. A request whose
// deadline passed while its body was read gets no slot.
func acquireConversionSlot(w http.ResponseWriter, r *http.Request) (release func(), ok bool) {
	if err := r.Context().Err(); err != nil {
		_ = writeHandledRequestError(w, newRequestTimeoutError(err))
		return nil, false
	}
	release, ok = tryAcquireConversionSlot()
	if !ok {
		writeUploadError(w, errConversionBusy)
	}
	return release, ok
}

func tryAcquireConversionSlot() (func(), bool) {
	limit := config.MaxConversions()
	conversions.Lock()
	defer conversions.Unlock()
	if limit > 0 && conversions.active >= limit {
		return nil, false
	}
	conversions.active++
	return func() {
		conversions.Lock()
		conversions.active--
		conversions.Unlock()
	}, true
}

// withConversionSlot holds a conversion slot while next runs. Place it after
// the middleware that reads the request body.
func withConversionSlot(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		release, ok := acquireConversionSlot(w, r)
		if !ok {
			return
		}
		defer release()
		next(w, r)
	}
}

func withConversionLimit(multipart, object http.HandlerFunc) http.HandlerFunc {
	return withConversionTransport(withTimeout(withLimit(multipart)), withObjectConversionLimit(object))
}

func withConversionTransport(multipartHandler, objectHandler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !isJSON(r) {
			multipartHandler(w, r)
			return
		}
		objectHandler(w, r)
	}
}

func withObjectConversionLimit(object http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !directRequest(w, r) {
			return
		}
		if !isJSON(r) {
			writeUploadError(w, upload.ErrInvalid)
			return
		}
		timeout := upload.ConversionTimeout
		if configured := config.RequestTimeout(); configured > 0 {
			timeout = min(configured, timeout)
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		// Read the whole body before taking a slot: the deadline bounds a
		// slow client, and the conversion then reads it from memory.
		deadline, _ := ctx.Deadline()
		setReadDeadline(w, deadline)
		body, err := readBodyBefore(ctx, r.Body, maxObjectConversionJSON)
		if err != nil {
			writeUploadError(w, err)
			return
		}
		setReadDeadline(w, time.Time{})
		r = r.WithContext(ctx)
		r.Body = io.NopCloser(bytes.NewReader(body))
		release, ok := acquireConversionSlot(w, r)
		if !ok {
			return
		}
		defer release()
		object(w, r)
	}
}

// setReadDeadline makes a stalled request body read fail at deadline, or
// clears the deadline when it is zero, where the server supports it. Where it
// does not, the request context still bounds the wait.
func setReadDeadline(w http.ResponseWriter, deadline time.Time) {
	_ = http.NewResponseController(w).SetReadDeadline(deadline)
}

// timedOut reports whether err from reading the request body comes from its
// deadline. The socket and context deadlines expire together, so either may
// interrupt the read first.
func timedOut(ctx context.Context, err error) bool {
	return ctx.Err() != nil || errors.Is(err, os.ErrDeadlineExceeded)
}

// readBodyBefore reads up to limit bytes of body, giving up when ctx is done.
// A read the deadline interrupts ends once the server closes the body after
// the handler returns, and it holds no conversion slot meanwhile. It does not
// touch the ResponseWriter, which may be gone by then.
func readBodyBefore(ctx context.Context, body io.Reader, limit int64) ([]byte, error) {
	type result struct {
		data []byte
		err  error
	}
	done := make(chan result, 1)
	go func() {
		data, err := io.ReadAll(io.LimitReader(body, limit+1))
		done <- result{data, err}
	}()
	select {
	case res := <-done:
		if res.err != nil {
			if timedOut(ctx, res.err) {
				return nil, context.DeadlineExceeded
			}
			return nil, fmt.Errorf("%w: %w", upload.ErrInvalid, res.err)
		}
		if int64(len(res.data)) > limit {
			return nil, fmt.Errorf("%w: body exceeds %d bytes", upload.ErrInvalid, limit)
		}
		return res.data, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func handleObjectBuild(w http.ResponseWriter, r *http.Request) {
	var request struct {
		uploadRefs
		Sources      map[uuid.UUID]uuid.UUID `json:"sources"`
		ImageOptions json.RawMessage         `json:"image_options"`
		BlankPages   json.RawMessage         `json:"blank_pages"`
		Chapters     json.RawMessage         `json:"chapters"`
		BuildRequest
	}
	if err := readLimitedUploadJSON(w, r, &request, (80<<10)+publication.MaxChapterJSON); err != nil {
		writeUploadError(w, err)
		return
	}
	req := normalizeBuildRequest(request.BuildRequest)
	if err := validatePublication(req); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	if err := parseBuildChapters(request.Chapters, &req, len(request.Assets)); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	if err := decodeBuildPageOptions(request.ImageOptions, &req.ImageOptions); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	if err := decodeBuildPageOptions(request.BlankPages, &req.BlankPages); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	if err := build.Options(req).ValidatePageOptions(len(request.Assets)); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	withObjectInputs(w, r, func(s upload.Service) (upload.Conversion, error) {
		return s.BeginBuild(r.Context(), request.Project, request.Assets, request.Sources)
	}, func(conversion upload.Conversion, files []objectInput) {
		images := make([]build.Image, len(files))
		for i, f := range files {
			images[i] = build.Image{Name: f.info.Name, Size: f.info.Size, Reader: f.reader}
		}
		writeBuild(w, r, req, images, func(book *build.Book) error {
			ctx := r.Context()
			output := selectBuildOutput(req)
			signed, err := conversion.WriteArchive(ctx, output.contentType, formatContentDisposition(output.filename), func(out io.Writer) error {
				return output.write(book, out)
			})
			if ctx.Err() != nil {
				err = ctx.Err()
			}
			if err != nil {
				writeUploadError(w, err)
				return err
			}
			return writeUploadJSON(w, struct {
				URL      string    `json:"url"`
				Filename string    `json:"filename"`
				Size     int64     `json:"size"`
				Project  uuid.UUID `json:"project"`
				Asset    uuid.UUID `json:"asset"`
			}{URL: signed.URL, Filename: output.filename, Size: signed.Size, Project: request.Project, Asset: signed.ID})
		})
	})
}

func withObjectInputs(w http.ResponseWriter, r *http.Request, begin func(upload.Service) (upload.Conversion, error), consume func(upload.Conversion, []objectInput)) {
	service, err := uploadService(r)
	if err != nil {
		writeUploadError(w, err)
		return
	}
	ctx := r.Context()
	conversion, err := begin(service)
	if err != nil {
		writeUploadError(w, err)
		return
	}
	defer conversion.End(ctx)
	file, err := os.CreateTemp("", "epub-web-inputs-*")
	if err != nil {
		writeUploadError(w, err)
		return
	}
	defer func() {
		_ = file.Close()
		_ = os.Remove(file.Name())
	}()

	// Each input is limited to its confirmed size and the sum was checked
	// before downloading. Sections keep only one file descriptor per book.
	files := make([]objectInput, 0, len(conversion.Inputs))
	var offset int64
	for _, input := range conversion.Inputs {
		if err := conversion.Copy(ctx, file, input); err != nil {
			if ctx.Err() != nil {
				err = ctx.Err()
			}
			writeUploadError(w, err)
			return
		}
		files = append(files, objectInput{reader: io.NewSectionReader(file, offset, input.Size), info: input})
		offset += input.Size
	}
	consume(conversion, files)
}
