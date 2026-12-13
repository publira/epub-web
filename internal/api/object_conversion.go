package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"

	"github.com/google/uuid"

	"github.com/publira/epub-web/internal/build"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/publication"
	"github.com/publira/epub-web/internal/upload"
)

var conversionSlots = make(chan struct{}, 4)

type objectInput struct {
	reader *io.SectionReader
	info   upload.Input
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
		select {
		case conversionSlots <- struct{}{}:
			defer func() { <-conversionSlots }()
		default:
			writeUploadError(w, upload.ErrBusy)
			return
		}
		timeout := upload.ConversionTimeout
		if configured := config.RequestTimeout(); configured > 0 {
			timeout = min(configured, timeout)
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		object(w, r.WithContext(ctx))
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
	if err := req.Metadata.Validate(); err != nil {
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
			filename := buildEPUBFilename(req.Title)
			signed, err := conversion.WriteBuild(ctx, formatContentDisposition(filename), book.WriteEPUB)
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
			}{URL: signed.URL, Filename: filename, Size: signed.Size, Project: request.Project, Asset: signed.ID})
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
