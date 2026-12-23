package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/publira/epub-web/internal/build"
	"github.com/publira/epub-web/internal/cbz"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/extract"
	"github.com/publira/epub-web/internal/logging"
	"github.com/publira/epub-web/internal/publication"
	"github.com/publira/epub-web/internal/storage"
)

type requestError struct {
	status  int
	code    string
	message string
	err     error
}

func (e *requestError) Error() string {
	if e == nil {
		return ""
	}
	if e.err != nil {
		return e.err.Error()
	}
	return e.code
}

func (e *requestError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.err
}

func parseBuildRequest(r *http.Request) BuildRequest {
	title := strings.TrimSpace(r.FormValue("title"))
	direction := r.FormValue("direction")
	layout := r.FormValue("layout")
	spread := r.FormValue("spread")

	authors := []string{}
	for _, name := range r.Form["authors"] {
		trimmed := strings.TrimSpace(name)
		if trimmed == "" {
			continue
		}
		authors = append(authors, trimmed)
	}
	for _, name := range r.Form["author"] {
		trimmed := strings.TrimSpace(name)
		if trimmed == "" {
			continue
		}
		authors = append(authors, trimmed)
	}

	language := strings.TrimSpace(r.FormValue("language"))
	coverStr := strings.TrimSpace(r.FormValue("cover"))
	normalizeRaster := strings.TrimSpace(r.FormValue("normalize_raster"))

	return normalizeBuildRequest(BuildRequest{
		OutputFormat:    r.FormValue("output_format"),
		Profile:         r.FormValue("profile"),
		Title:           title,
		Authors:         authors,
		Direction:       direction,
		Layout:          layout,
		Spread:          spread,
		Language:        language,
		Cover:           coverStr == "true" || coverStr == "1",
		ViewportMode:    r.FormValue("viewport"),
		ViewportWidth:   r.FormValue("viewport_width"),
		ViewportHeight:  r.FormValue("viewport_height"),
		NormalizeRaster: normalizeRaster == "true" || normalizeRaster == "1",
		SplitPolicy:     r.FormValue("split_policy"),
		ImageQualityOptions: build.ImageQualityOptions{
			ImagePreset:      r.FormValue("image_preset"),
			ImageMaxLongEdge: r.FormValue("image_max_long_edge"),
			ImageJPEGQuality: r.FormValue("image_jpeg_quality"),
			ImageFormat:      r.FormValue("image_format"),
		},
	})
}

func parseMultipartBuildMetadata(r *http.Request, req *BuildRequest) error {
	if fields := r.MultipartForm.Value["metadata"]; len(fields) != 0 {
		if len(fields) != 1 || len(fields[0]) > publication.MaxMetadataBytes {
			return publication.ErrMetadata
		}
		dec := json.NewDecoder(strings.NewReader(fields[0]))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req.Metadata); err != nil {
			return publication.ErrMetadata
		}
		if err := dec.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
			return publication.ErrMetadata
		}
	}
	if fields := r.MultipartForm.Value["cover_index"]; len(fields) != 0 {
		if len(fields) != 1 {
			return build.ErrImageOptions
		}
		i, err := strconv.Atoi(fields[0])
		if err != nil {
			return build.ErrImageOptions
		}
		req.CoverIndex = &i
	}
	return validatePublication(*req)
}

// validatePublication checks the normalized fields that describe the book.
func validatePublication(req BuildRequest) error {
	if err := publication.ValidateTitleAndAuthors(req.Title, req.Authors); err != nil {
		return err
	}
	if err := publication.ValidateLanguage(req.Language, config.SupportedLanguages()); err != nil {
		return err
	}
	return req.Metadata.Validate()
}

func parseMultipartBuildChapters(r *http.Request, req *BuildRequest, count int) error {
	fields := r.MultipartForm.Value["chapters"]
	switch len(fields) {
	case 0:
		return nil
	case 1:
		return parseBuildChapters([]byte(fields[0]), req, count)
	default:
		return publication.ErrChapters
	}
}

func parseBuildChapters(raw []byte, req *BuildRequest, count int) error {
	if raw == nil {
		return nil
	}
	if len(raw) > publication.MaxChapterJSON {
		return publication.ErrChapters
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req.Chapters); err != nil {
		return publication.ErrChapters
	}
	if err := dec.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
		return publication.ErrChapters
	}
	return publication.ValidateChapters(req.Chapters, count)
}

func parseMultipartPageOptions(r *http.Request, req *BuildRequest, count int) error {
	for _, field := range []struct {
		name string
		dest any
	}{
		{"image_options", &req.ImageOptions},
		{"blank_pages", &req.BlankPages},
	} {
		fields := r.MultipartForm.Value[field.name]
		if len(fields) > 1 {
			return build.ErrImageOptions
		}
		if len(fields) == 1 {
			if err := decodeBuildPageOptions([]byte(fields[0]), field.dest); err != nil {
				return err
			}
		}
	}
	return build.Options(*req).ValidatePageOptions(count)
}

func decodeBuildPageOptions(raw []byte, dest any) error {
	if raw == nil {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		return build.ErrImageOptions
	}
	if err := dec.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
		return build.ErrImageOptions
	}
	return nil
}

func normalizeBuildRequest(req BuildRequest) BuildRequest {
	req.Title = strings.TrimSpace(req.Title)
	req.Language = strings.TrimSpace(req.Language)
	authors := req.Authors[:0]
	for _, author := range req.Authors {
		if name := strings.TrimSpace(author); name != "" {
			authors = append(authors, name)
		}
	}
	req.Authors = authors
	if req.Title == "" {
		req.Title = "Untitled"
	}
	if req.Direction == "" {
		req.Direction = "rtl"
	}
	if req.Layout == "" {
		req.Layout = "pre-paginated"
	}
	if req.Spread == "" {
		req.Spread = "right"
	}
	if req.Language == "" {
		langs := config.SupportedLanguages()
		req.Language = langs[0]
	}

	return req
}

func writeJSONError(w http.ResponseWriter, status int, code string, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(ErrorResponse{
		Code:    code,
		Message: message,
	}); err != nil {
		slog.Error("failed to encode error response", "operation", "write_error_response",
			"error_class", logging.ErrorClass(err, "response_write_failure"), "status", status, "code", code)
	}
}

func operationErrorAttrs(operation, fallback string, err error) []slog.Attr {
	if failure, ok := errors.AsType[*storage.OperationError](err); ok {
		return failure.LogAttrs()
	}
	return []slog.Attr{
		slog.String("operation", operation),
		slog.String("error_class", logging.ErrorClass(err, fallback)),
	}
}

func newRequestTimeoutError(err error) error {
	return &requestError{
		status:  http.StatusGatewayTimeout,
		code:    "request_timeout",
		message: "Request timed out.",
		err:     err,
	}
}

func newBadRequestError(code string, message string, err error) error {
	return &requestError{
		status:  http.StatusBadRequest,
		code:    code,
		message: message,
		err:     err,
	}
}

func writeHandledRequestError(w http.ResponseWriter, err error) bool {
	if reqErr, ok := asRequestError(err); ok {
		writeJSONError(w, reqErr.status, reqErr.code, reqErr.message)
		return true
	}

	return false
}

func asRequestError(err error) (*requestError, bool) {
	var reqErr *requestError
	if !errors.As(err, &reqErr) {
		return nil, false
	}

	return reqErr, true
}

func extractZIPFilename(epubFilename string) string {
	base := strings.TrimSpace(epubFilename)
	base = strings.TrimSuffix(base, ".epub")
	base = strings.TrimSuffix(base, ".EPUB")
	if base == "" {
		base = "extracted"
	}
	return base + ".zip"
}

func buildExtractContentDisposition(epubFilename string) string {
	return formatContentDisposition(extractZIPFilename(epubFilename))
}

// archiveFilename names a file after a title from the client.
func archiveFilename(title, fallback, extension string) string {
	filename := strings.TrimSpace(title)
	if filename == "" {
		filename = fallback
	}
	// Bound the attachment header independently of the publication title.
	return strings.ToValidUTF8(filename[:min(len(filename), 512)], "") + extension
}

// buildOutput describes the file a build request asks for.
type buildOutput struct {
	contentType string
	filename    string
	write       func(*build.Book, io.Writer) error
}

func selectBuildOutput(req BuildRequest) buildOutput {
	if req.OutputFormat == build.OutputCBZ {
		return buildOutput{cbz.MIMEType, archiveFilename(req.Title, "Untitled", ".cbz"), (*build.Book).WriteCBZ}
	}
	return buildOutput{"application/epub+zip", archiveFilename(req.Title, "Untitled", ".epub"), (*build.Book).WriteEPUB}
}

func formatContentDisposition(filename string) string {
	fallback := toASCIIFilename(filename)
	encoded := url.PathEscape(filename)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, fallback, encoded)
}

func toASCIIFilename(filename string) string {
	var b strings.Builder
	for _, r := range filename {
		if r >= 0x20 && r <= 0x7E && r != '"' && r != '\\' && r != ';' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}

	result := strings.TrimSpace(b.String())
	if strings.Trim(result, "._-") == "" {
		return "download.epub"
	}

	return result
}

func encodeExtractImageMimeTypes(images []extract.Image) string {
	mimeTypes := make(map[string]string, len(images))
	for _, image := range images {
		mimeType := strings.TrimSpace(image.MIMEType)
		if !strings.HasPrefix(strings.ToLower(mimeType), "image/") {
			continue
		}
		mimeTypes[image.Href] = mimeType
	}

	encoded, err := json.Marshal(mimeTypes)
	if err != nil {
		return ""
	}

	escaped := url.PathEscape(string(encoded))
	if len(escaped) > 4096 {
		return ""
	}
	return escaped
}

func buildRequestError(err error) error {
	switch {
	case errors.Is(err, build.ErrOutputFormat):
		return newBadRequestError("invalid_output_format", "Invalid output format.", err)
	case errors.Is(err, build.ErrProfile):
		return newBadRequestError("invalid_profile", "Invalid publication profile.", err)
	case errors.Is(err, publication.ErrChapters):
		return newBadRequestError("invalid_chapters", "Invalid chapter markers for the submitted images.", err)
	case errors.Is(err, publication.ErrMetadata):
		return newBadRequestError("invalid_metadata", "Publication metadata is invalid or exceeds its size limit.", err)
	case errors.Is(err, publication.ErrLanguage):
		return newBadRequestError("invalid_language", "Invalid or unsupported publication language.", err)
	case errors.Is(err, build.ErrNoImages):
		return newBadRequestError("no_images_provided", "No images provided.", err)
	case errors.Is(err, build.ErrLayout):
		return newBadRequestError("invalid_layout", "Invalid layout.", err)
	case errors.Is(err, build.ErrSpread):
		return newBadRequestError("invalid_spread", "Invalid spread.", err)
	case errors.Is(err, build.ErrSplitPolicy):
		return newBadRequestError("invalid_split_policy", "Invalid split policy.", err)
	case errors.Is(err, build.ErrImageOptions):
		return newBadRequestError("invalid_image_options", "Invalid page options for the submitted images or blank pages.", err)
	case errors.Is(err, build.ErrViewportMode):
		return newBadRequestError("invalid_viewport_mode", "Invalid viewport mode.", err)
	case errors.Is(err, build.ErrViewportDimensions):
		return newBadRequestError("invalid_viewport_dimensions", "Viewport width and height must be integers between 1 and 2147483647.", err)
	case errors.Is(err, build.ErrImageQuality):
		return newBadRequestError("invalid_image_quality", "Invalid image preset, format, maximum long edge, or JPEG quality.", err)
	case errors.Is(err, build.ErrRasterMode):
		return newBadRequestError("invalid_raster_mode", "Raster normalization requires a uniform fixed-layout page size.", err)
	case errors.Is(err, build.ErrAddImage):
		return newBadRequestError("invalid_image", "Failed to add image.", err)
	default:
		return conversionRequestError(err)
	}
}

func extractRequestError(err error) error {
	switch {
	case errors.Is(err, extract.ErrReadSize):
		return &requestError{
			status:  http.StatusInternalServerError,
			code:    "read_epub_size_failed",
			message: "Failed to read EPUB file size.",
			err:     err,
		}
	case errors.Is(err, extract.ErrInvalidEPUB):
		return newBadRequestError("invalid_epub", "Failed to decode EPUB.", err)
	case errors.Is(err, extract.ErrSpineImages):
		return &requestError{
			status:  http.StatusInternalServerError,
			code:    "extract_images_failed",
			message: "Failed to extract images.",
			err:     err,
		}
	default:
		return conversionRequestError(err)
	}
}

func conversionRequestError(err error) error {
	switch {
	case errors.Is(err, build.ErrPageLimit), errors.Is(err, extract.ErrPageLimit):
		return newBadRequestError("page_limit_exceeded", "Page limit exceeded.", err)
	case errors.Is(err, build.ErrAssetSize), errors.Is(err, extract.ErrAssetSize):
		return newBadRequestError("asset_size_limit_exceeded", "Asset size limit exceeded.", err)
	case errors.Is(err, build.ErrImagePixels), errors.Is(err, extract.ErrImagePixels):
		return newBadRequestError("image_pixels_limit_exceeded", "Image pixel limit exceeded.", err)
	case errors.Is(err, build.ErrImageLongEdge), errors.Is(err, extract.ErrImageLongEdge):
		return newBadRequestError("image_long_edge_limit_exceeded", "Image long edge limit exceeded.", err)
	case errors.Is(err, build.ErrImageDimensions), errors.Is(err, extract.ErrImageDimensions):
		return newBadRequestError("invalid_image", "Failed to parse image dimensions.", err)
	case errors.Is(err, extract.ErrImageFormat):
		return newBadRequestError("invalid_image", "Unsupported image format.", err)
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return newRequestTimeoutError(err)
	default:
		return err
	}
}
