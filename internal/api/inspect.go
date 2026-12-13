package api

import (
	"net/http"

	"github.com/publira/epub-web/internal/extract"
	"github.com/publira/epub-web/internal/upload"
)

// Inspect is POST /api/v1/inspect, accepting multipart or confirmed upload references.
var Inspect http.Handler = withLog(withFetchSiteCheck(withConversionTransport(
	withTimeout(inspectMultipartLimit(withLimit(handleInspect))),
	withObjectConversionLimit(handleObjectInspect),
)))

func inspectMultipartLimit(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		select {
		case conversionSlots <- struct{}{}:
			defer func() { <-conversionSlots }()
		default:
			writeUploadError(w, upload.ErrBusy)
			return
		}
		// Apply an absolute cap even when the configured upload limit is unlimited.
		r.Body = http.MaxBytesReader(w, r.Body, 256<<20)
		next(w, r)
	}
}

func handleInspect(w http.ResponseWriter, r *http.Request) {
	file, _, err := r.FormFile("epub")
	if err != nil {
		_ = writeHandledRequestError(w, newBadRequestError("missing_epub_file", "Failed to get EPUB file.", err))
		return
	}
	defer func() { _ = file.Close() }()
	writeInspection(w, r, file)
}

func handleObjectInspect(w http.ResponseWriter, r *http.Request) {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	withObjectInputs(w, r, func(s upload.Service) (upload.Conversion, error) {
		return s.Begin(r.Context(), request.Project, request.Assets, upload.Extract)
	}, func(_ upload.Conversion, files []objectInput) {
		writeInspection(w, r, files[0].reader)
	})
}

func writeInspection(w http.ResponseWriter, r *http.Request, file extract.Input) {
	report, err := extract.Inspect(r.Context(), file)
	if err != nil {
		if r.Context().Err() != nil {
			_ = writeHandledRequestError(w, newRequestTimeoutError(err))
		} else {
			writeJSONError(w, http.StatusInternalServerError, "inspect_failed", "Failed to inspect EPUB.")
		}
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	_ = writeUploadJSON(w, report)
}
