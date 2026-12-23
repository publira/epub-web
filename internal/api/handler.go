// Package api implements the EPUB endpoints served by the Go Route Handlers under app/api.
package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/publira/epub-web/internal/build"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/extract"
	"github.com/publira/epub-web/internal/logging"
	"github.com/publira/epub-web/internal/publication"
	"github.com/publira/epub-web/internal/upload"
)

// Build is POST /api/build: images in, a fixed-layout EPUB or a CBZ out.
var Build http.Handler = withLog(withFetchSiteCheck(withConversionLimit(handleBuild, handleObjectBuild)))

// Extract is POST /api/extract: an EPUB in, its spine images as a ZIP out.
var Extract http.Handler = withLog(withFetchSiteCheck(withConversionLimit(withConversionSlot(handleExtract), handleObjectExtract)))

type ErrorResponse struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type BuildRequest struct {
	OutputFormat    string `json:"output_format"`
	Profile         string `json:"profile"`
	Title           string
	Authors         []string
	Direction       string
	Layout          string
	Spread          string
	Language        string
	Cover           bool
	CoverIndex      *int                     `json:"cover_index"`
	Metadata        publication.Metadata     `json:"metadata"`
	Chapters        []publication.Chapter    `json:"-"`
	ViewportMode    string                   `json:"viewport"`
	ViewportWidth   string                   `json:"viewport_width"`
	ViewportHeight  string                   `json:"viewport_height"`
	NormalizeRaster bool                     `json:"normalize_raster"`
	SplitPolicy     string                   `json:"split_policy"`
	ImageOptions    []build.ImageOptions     `json:"-"`
	BlankPages      []build.BlankPageOptions `json:"-"`
	build.ImageQualityOptions
}

func handleExtract(w http.ResponseWriter, r *http.Request) {
	file, header, err := r.FormFile("epub")
	if err != nil {
		slog.Warn("extract: missing epub file", "operation", "open_epub_upload",
			"error_class", logging.ErrorClass(err, "invalid_multipart"))
		writeJSONError(w, http.StatusBadRequest, "missing_epub_file", "Failed to get EPUB file.")
		return
	}
	defer func() { _ = file.Close() }()

	writeExtract(w, r, file, header.Filename, header.Size)
}

func writeExtract(w http.ResponseWriter, r *http.Request, file extract.Input, name string, size int64) {
	slog.Info("extract: start", "size", size)

	book, err := extract.Open(r.Context(), file)
	if err != nil {
		if writeHandledRequestError(w, extractRequestError(err)) {
			return
		}
		slog.LogAttrs(r.Context(), slog.LevelError, "extract: unexpected failure", operationErrorAttrs("open_epub", "extract_failure", err)...)
		writeJSONError(w, http.StatusInternalServerError, "extract_images_failed", "Failed to extract images.")
		return
	}

	if err := r.Context().Err(); err != nil {
		writeJSONError(w, http.StatusGatewayTimeout, "request_timeout", "Request timed out.")
		return
	}

	slog.Info("extract: checks done", "images", len(book.Images))

	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", buildExtractContentDisposition(name))
	if r.FormValue("include_metadata") == "1" {
		w.Header().Set("X-EPUB-Extract-Metadata", "zip-v1")
		_ = book.WriteMetadataZIP(r.Context(), w)
		return
	}
	w.Header().Set("X-EPUB-Reading-Direction", book.ReadingDirection)
	w.Header().Set("X-EPUB-Spread-Start", strconv.Itoa(book.SpreadStartIndex))
	// Keep legacy headers small even for long titles and manifest paths.
	title := strings.ToValidUTF8(book.Title[:min(len(book.Title), 512)], "")
	w.Header().Set("X-EPUB-Title", url.PathEscape(title))
	if imageMimeTypes := encodeExtractImageMimeTypes(book.Images); imageMimeTypes != "" {
		w.Header().Set("X-EPUB-Image-MIME-Types", imageMimeTypes)
	}

	if err := book.WriteZIP(r.Context(), w); err != nil {
		return
	}

	slog.Info("extract: done", "images", len(book.Images))
}

func handleBuild(w http.ResponseWriter, r *http.Request) {
	req := parseBuildRequest(r)
	if err := parseMultipartBuildMetadata(r, &req); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	files := r.MultipartForm.File["images"]
	if err := parseMultipartBuildChapters(r, &req, len(files)); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}
	if err := parseMultipartPageOptions(r, &req, len(files)); err != nil {
		writeHandledRequestError(w, buildRequestError(err))
		return
	}

	release, ok := acquireConversionSlot(w, r)
	if !ok {
		return
	}
	defer release()

	images, closeImages, err := openMultipartBuildImages(files)
	if err != nil {
		writeHandledRequestError(w, err)
		return
	}
	defer closeImages()

	writeBuild(w, r, req, images, func(book *build.Book) error {
		output := selectBuildOutput(req)
		w.Header().Set("Content-Type", output.contentType)
		w.Header().Set("Content-Disposition", formatContentDisposition(output.filename))
		return output.write(book, w)
	})
}

func writeBuild(w http.ResponseWriter, r *http.Request, req BuildRequest, images []build.Image, publish func(*build.Book) error) {
	slog.Info("build: start", "images", len(images))

	book, err := build.Prepare(r.Context(), build.Options(req), images, config.MaxConversionScratchBytes())
	if err != nil {
		if errors.Is(err, build.ErrScratchLimit) {
			writeUploadError(w, upload.ErrQuota)
			return
		}
		if writeHandledRequestError(w, buildRequestError(err)) {
			return
		}
		slog.LogAttrs(r.Context(), slog.LevelError, "build: unexpected failure", operationErrorAttrs("prepare_epub", "build_failure", err)...)
		writeJSONError(w, http.StatusInternalServerError, "invalid_image", "Failed to add image.")
		return
	}
	defer book.Close()

	if err := r.Context().Err(); err != nil {
		writeJSONError(w, http.StatusGatewayTimeout, "request_timeout", "Request timed out.")
		return
	}

	if book.Profile != nil {
		// The report contains a fixed set of finding codes and one generated
		// path per code, keeping the header small on both Build transports.
		report, err := json.Marshal(book.Profile)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "build_failed", "Failed to report publication profile checks.")
			return
		}
		w.Header().Set("X-EPUB-Build-Profile", string(report))
	}

	if err := publish(book); err != nil {
		slog.LogAttrs(r.Context(), slog.LevelError, "build: output failed", operationErrorAttrs("publish_epub", "output_failure", err)...)
		return
	}

	slog.Info("build: done")
}

func openMultipartBuildImages(files []*multipart.FileHeader) ([]build.Image, func(), error) {
	if err := build.ValidatePageCount(len(files)); err != nil {
		return nil, nil, buildRequestError(err)
	}
	images := make([]build.Image, 0, len(files))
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
		images = append(images, build.Image{Name: header.Filename, Size: header.Size, Reader: f})
	}
	return images, closeImages, nil
}
