package api

import (
	"context"
	"io"
	"net/http"
	"os"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/upload"
)

var conversionSlots = make(chan struct{}, 4)

type objectInput struct {
	reader *io.SectionReader
	info   upload.Input
}

func withConversionLimit(multipart, object http.HandlerFunc) http.HandlerFunc {
	multipartHandler := withTimeout(withLimit(multipart))
	return func(w http.ResponseWriter, r *http.Request) {
		if !isJSON(r) {
			multipartHandler(w, r)
			return
		}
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
		BuildRequest
	}
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	req := normalizeBuildRequest(request.BuildRequest)
	withObjectInputs(w, r, request.uploadRefs, upload.Build, func(conversion upload.Conversion, files []objectInput) {
		images := make([]buildImage, len(files))
		for i, f := range files {
			images[i] = buildImage{name: f.info.Name, size: f.info.Size, reader: f.reader}
		}
		writeBuild(w, r, req, images, upload.MaxBuildOutputBytes, func(doc *epub.Document) error {
			ctx := r.Context()
			filename := buildEPUBFilename(req.Title)
			signed, err := conversion.WriteBuild(ctx, formatContentDisposition(filename), func(out io.Writer) error {
				return epub.Encode(out, doc)
			})
			if ctx.Err() != nil {
				err = ctx.Err()
			}
			if err != nil {
				writeUploadError(w, err)
				return err
			}
			return writeUploadJSON(w, struct {
				URL      string `json:"url"`
				Filename string `json:"filename"`
			}{URL: signed.URL, Filename: filename})
		})
	})
}

func handleObjectExtract(w http.ResponseWriter, r *http.Request) {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	withObjectInputs(w, r, request, upload.Extract, func(_ upload.Conversion, files []objectInput) {
		f := files[0]
		writeExtract(w, r, f.reader, f.info.Name, f.info.Size)
	})
}

func withObjectInputs(w http.ResponseWriter, r *http.Request, refs uploadRefs, mode upload.Mode, consume func(upload.Conversion, []objectInput)) {
	service, err := uploadService(r)
	if err != nil {
		writeUploadError(w, err)
		return
	}
	ctx := r.Context()
	conversion, err := service.Begin(ctx, refs.Project, refs.Assets, mode)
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
