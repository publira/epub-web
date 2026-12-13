package api

import (
	"context"
	"io"
	"net/http"
	"os"

	"github.com/publira/epub-web/internal/upload"
)

var conversionSlots = make(chan struct{}, 4)

type objectInput struct {
	file *os.File
	info upload.Input
}

func withConversionLimit(next http.HandlerFunc) http.HandlerFunc {
	multipartHandler := withLimit(next)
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
		ctx, cancel := context.WithTimeout(r.Context(), upload.ConversionTimeout)
		defer cancel()
		next(w, r.WithContext(ctx))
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
	withObjectInputs(w, r, request.uploadRefs, upload.Build, func(files []objectInput) {
		images := make([]buildImage, len(files))
		for i, f := range files {
			images[i] = buildImage{name: f.info.Name, size: f.info.Size, reader: f.file}
		}
		writeBuild(w, r, normalizeBuildRequest(request.BuildRequest), images)
	})
}

func handleObjectExtract(w http.ResponseWriter, r *http.Request) {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	withObjectInputs(w, r, request, upload.Extract, func(files []objectInput) {
		f := files[0]
		writeExtract(w, r, f.file, f.info.Name, f.info.Size)
	})
}

func withObjectInputs(w http.ResponseWriter, r *http.Request, refs uploadRefs, mode upload.Mode, consume func([]objectInput)) {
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
	dir, err := os.MkdirTemp("", "epub-web-inputs-*")
	if err != nil {
		writeUploadError(w, err)
		return
	}
	defer func() { _ = os.RemoveAll(dir) }()

	files := make([]objectInput, 0, len(conversion.Inputs))
	defer func() {
		for _, f := range files {
			_ = f.file.Close()
		}
	}()
	for _, input := range conversion.Inputs {
		file, err := os.CreateTemp(dir, "*")
		if err != nil {
			writeUploadError(w, err)
			return
		}
		files = append(files, objectInput{file: file, info: input})
		if err := conversion.Copy(ctx, file, input); err != nil {
			writeUploadError(w, err)
			return
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			writeUploadError(w, err)
			return
		}
	}
	consume(files)
}
