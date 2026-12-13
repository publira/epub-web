// Package api implements the EPUB endpoints served by the Go Route Handlers under app/api.
package api

import (
	"errors"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/storage"
	"github.com/publira/epub-web/internal/upload"
)

// Build is POST /api/build: images in, a fixed-layout EPUB out.
var Build http.Handler = withLog(withFetchSiteCheck(withConversionLimit(handleBuild, handleObjectBuild)))

// Extract is POST /api/extract: an EPUB in, its spine images as a ZIP out.
var Extract http.Handler = withLog(withFetchSiteCheck(withConversionLimit(handleExtract, withTimeout(handleObjectExtract))))

type ErrorResponse struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type BuildRequest struct {
	Title          string
	Authors        []string
	Direction      string
	Layout         string
	Spread         string
	Language       string
	Cover          bool
	ViewportMode   string `json:"viewport"`
	ViewportWidth  string `json:"viewport_width"`
	ViewportHeight string `json:"viewport_height"`
}

func handleExtract(w http.ResponseWriter, r *http.Request) {
	file, header, err := r.FormFile("epub")
	if err != nil {
		slog.Warn("extract: missing epub file", "error", err)
		writeJSONError(w, http.StatusBadRequest, "missing_epub_file", "Failed to get EPUB file.")
		return
	}
	defer func() { _ = file.Close() }()

	writeExtract(w, r, file, header.Filename, header.Size)
}

func writeExtract(w http.ResponseWriter, r *http.Request, file epubInput, name string, size int64) {
	slog.Info("extract: start", "filename", name, "size", size)

	extracted, err := extractSpineImageRefs(r.Context(), file, name)
	if err != nil {
		if writeHandledRequestError(w, err) {
			return
		}
		slog.Error("extract: unexpected failure", "filename", name, "error", err)
		writeJSONError(w, http.StatusInternalServerError, "extract_images_failed", "Failed to extract images.")
		return
	}

	if err := r.Context().Err(); err != nil {
		writeJSONError(w, http.StatusGatewayTimeout, "request_timeout", "Request timed out.")
		return
	}

	slog.Info("extract: checks done", "filename", name, "images", len(extracted.refs))

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", buildExtractContentDisposition(name))
	w.Header().Set("X-EPUB-Reading-Direction", extracted.readingDirection)
	w.Header().Set("X-EPUB-Spread-Start", strconv.Itoa(extracted.spreadStartIndex))
	w.Header().Set("X-EPUB-Title", url.PathEscape(extracted.title))
	if imageMimeTypes := encodeExtractImageMimeTypes(extracted.refs); imageMimeTypes != "" {
		w.Header().Set("X-EPUB-Image-MIME-Types", imageMimeTypes)
	}

	if err := writeExtractArchive(r.Context(), w, name, extracted.refs); err != nil {
		return
	}

	slog.Info("extract: done", "filename", name, "images", len(extracted.refs))
}

func handleBuild(w http.ResponseWriter, r *http.Request) {
	req := parseBuildRequest(r)

	images, closeImages, err := openMultipartBuildImages(r.MultipartForm.File["images"])
	if err != nil {
		writeHandledRequestError(w, err)
		return
	}
	defer closeImages()

	writeBuild(w, r, req, images, 0, func(doc *epub.Document) error {
		w.Header().Set("Content-Type", "application/epub+zip")
		w.Header().Set("Content-Disposition", formatContentDisposition(buildEPUBFilename(req.Title)))
		return epub.Encode(w, doc)
	})
}

func writeBuild(w http.ResponseWriter, r *http.Request, req BuildRequest, images []buildImage, scratchLimit int64, publish func(*epub.Document) error) {
	slog.Info("build: start", "title", req.Title, "images", len(images), "direction", req.Direction, "spread", req.Spread, "language", req.Language, "cover", req.Cover)

	scratch := &buildScratch{ctx: r.Context(), limit: scratchLimit}
	defer scratch.close()
	doc, err := buildDocument(r.Context(), req, images, scratch)
	if err != nil {
		if errors.Is(err, storage.ErrObjectTooLarge) {
			writeUploadError(w, upload.ErrQuota)
			return
		}
		if writeHandledRequestError(w, err) {
			return
		}
		slog.Error("build: unexpected failure", "title", req.Title, "error", err)
		writeJSONError(w, http.StatusInternalServerError, "invalid_image", "Failed to add image.")
		return
	}

	if err := r.Context().Err(); err != nil {
		writeJSONError(w, http.StatusGatewayTimeout, "request_timeout", "Request timed out.")
		return
	}

	if err := publish(doc); err != nil {
		slog.Error("build: output failed", "title", req.Title, "error", err)
		return
	}

	slog.Info("build: done", "title", req.Title)
}

func openMultipartBuildImages(files []*multipart.FileHeader) ([]buildImage, func(), error) {
	if err := validateBuildPageCount(len(files)); err != nil {
		return nil, nil, err
	}
	images := make([]buildImage, 0, len(files))
	opened := make([]multipart.File, 0, len(files))
	closeImages := func() {
		for _, f := range opened {
			_ = f.Close()
		}
	}
	for _, header := range files {
		f, err := header.Open()
		if err != nil {
			closeImages()
			return nil, nil, newBadRequestError("open_image_failed", "Failed to open image.", err)
		}
		opened = append(opened, f)
		images = append(images, buildImage{name: header.Filename, size: header.Size, reader: f})
	}
	return images, closeImages, nil
}
