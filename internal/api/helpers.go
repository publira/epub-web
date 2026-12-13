package api

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"

	_ "image/gif"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
	_ "golang.org/x/image/webp"
	"golang.org/x/sync/errgroup"
)

type requestError struct {
	status  int
	code    string
	message string
	err     error
}

type imageMetrics struct {
	pixels   int64
	longEdge int64
}

type extractedSpineImages struct {
	refs             []epub.SpineImageReference
	readingDirection string
	spreadStartIndex int
	title            string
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

	return normalizeBuildRequest(BuildRequest{
		Title:          title,
		Authors:        authors,
		Direction:      direction,
		Layout:         layout,
		Spread:         spread,
		Language:       language,
		Cover:          coverStr == "true" || coverStr == "1",
		ViewportMode:   r.FormValue("viewport"),
		ViewportWidth:  r.FormValue("viewport_width"),
		ViewportHeight: r.FormValue("viewport_height"),
	})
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
		slog.Error("failed to encode error response", "error", err)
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

func buildEPUBFilename(title string) string {
	filename := strings.TrimSpace(title)
	if filename == "" {
		filename = "Untitled"
	}
	return filename + ".epub"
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

type epubInput interface {
	io.ReaderAt
	io.Seeker
}

func extractSpineImageRefs(ctx context.Context, file epubInput, filename string) (*extractedSpineImages, error) {
	size, err := getFileSize(file)
	if err != nil {
		slog.Error("extract: failed to get file size", "error", err)
		return nil, &requestError{
			status:  http.StatusInternalServerError,
			code:    "read_epub_size_failed",
			message: "Failed to read EPUB file size.",
			err:     err,
		}
	}

	doc, err := decodeExtractBook(ctx, file, size)
	if err != nil {
		if ctx.Err() != nil {
			return nil, newRequestTimeoutError(ctx.Err())
		}
		slog.Warn("extract: failed to decode epub", "filename", filename, "error", err)
		return nil, newBadRequestError("invalid_epub", "Failed to decode EPUB.", err)
	}

	maxPages := config.MaxPages()
	if maxPages > 0 && len(doc.Pages) > maxPages {
		slog.Warn("extract: too many pages", "filename", filename, "pages", len(doc.Pages), "maxPages", maxPages)
		return nil, newBadRequestError("page_limit_exceeded", "Page limit exceeded.", fmt.Errorf("page count %d exceeded max pages %d", len(doc.Pages), maxPages))
	}

	refs, err := collectExtractRefs(ctx, doc)
	if err != nil {
		if ctx.Err() != nil {
			return nil, newRequestTimeoutError(ctx.Err())
		}
		if errors.Is(err, errExtractBounds) {
			return nil, newBadRequestError("invalid_epub", "Failed to decode EPUB.", err)
		}
		slog.Error("extract: failed to extract images", "filename", filename, "error", err)
		return nil, &requestError{
			status:  http.StatusInternalServerError,
			code:    "extract_images_failed",
			message: "Failed to extract images.",
			err:     err,
		}
	}

	if err := validateExtractRefs(ctx, filename, refs); err != nil {
		return nil, err
	}

	readingDirection := normalizeReadingDirection(doc.Direction)

	return &extractedSpineImages{
		refs:             refs,
		readingDirection: readingDirection,
		spreadStartIndex: findSpreadStartIndex(refs, readingDirection),
		title:            extractDocumentTitle(doc),
	}, nil
}

func extractDocumentTitle(doc *epub.Document) string {
	if doc == nil {
		return "Untitled"
	}

	if title := strings.TrimSpace(doc.Metadata.Title); title != "" {
		return title
	}

	if title := strings.TrimSpace(doc.Title); title != "" {
		return title
	}

	return "Untitled"
}

func normalizeReadingDirection(direction string) string {
	if strings.EqualFold(strings.TrimSpace(direction), "ltr") {
		return "ltr"
	}

	return "rtl"
}

func findSpreadStartIndex(refs []epub.SpineImageReference, direction string) int {
	if len(refs) < 2 {
		return len(refs)
	}

	firstPage := refs[0].Page
	if firstPage == nil {
		return 0
	}

	spread := strings.ToLower(strings.TrimSpace(firstPage.Spread))
	if spread == "center" {
		return 1
	}

	// The viewer pairs pages from spreadStartIndex and assigns the first page
	// to the reading side at an even offset: right for RTL, left for LTR.
	// Leave the first page unpaired when its EPUB page-spread position is the
	// opposite side, so the next page starts the viewer's paired spreads.
	if (direction == "rtl" && spread == "left") ||
		(direction == "ltr" && spread == "right") {
		return 1
	}

	return 0
}

func encodeExtractImageMimeTypes(refs []epub.SpineImageReference) string {
	mimeTypes := make(map[string]string, len(refs))
	for _, ref := range refs {
		if ref.Asset == nil {
			continue
		}

		mimeType := strings.TrimSpace(ref.Asset.MimeType)
		if !strings.HasPrefix(strings.ToLower(mimeType), "image/") {
			continue
		}
		mimeTypes[ref.Href] = mimeType
	}

	encoded, err := json.Marshal(mimeTypes)
	if err != nil {
		return ""
	}

	return url.PathEscape(string(encoded))
}

func validateExtractRefs(ctx context.Context, filename string, refs []epub.SpineImageReference) error {
	maxAssetSize := config.MaxAssetBytes()
	maxImagePixels := config.MaxImagePixels()
	maxImageLongEdge := config.MaxImageLongEdge()
	var metricsCache sync.Map

	var eg errgroup.Group
	eg.SetLimit(config.Workers())

	for _, ref := range refs {
		eg.Go(func() error {
			if err := ctx.Err(); err != nil {
				return newRequestTimeoutError(err)
			}

			assetSize := int64(ref.Asset.Size)
			if maxAssetSize > 0 && assetSize > maxAssetSize {
				slog.Warn("extract: asset size limit exceeded", "filename", filename, "href", ref.Href, "assetSize", assetSize, "maxAssetSize", maxAssetSize)
				return newBadRequestError("asset_size_limit_exceeded", "Asset size limit exceeded.", fmt.Errorf("asset %s exceeded size limit", ref.Href))
			}

			if maxImagePixels > 0 || maxImageLongEdge > 0 {
				var metrics imageMetrics

				if cached, ok := metricsCache.Load(ref.Href); ok {
					metrics = cached.(imageMetrics)
				} else {
					decodedMetrics, pixelErr := getAssetImageMetrics(ref.Asset)
					if pixelErr != nil {
						slog.Warn("extract: failed to decode image dimensions", "filename", filename, "href", ref.Href, "error", pixelErr)
						return newBadRequestError("invalid_image", "Failed to parse image dimensions.", pixelErr)
					}

					metrics = decodedMetrics
					metricsCache.Store(ref.Href, metrics)
				}

				if maxImagePixels > 0 && metrics.pixels > maxImagePixels {
					slog.Warn("extract: image pixels limit exceeded", "filename", filename, "href", ref.Href, "pixels", metrics.pixels, "maxPixels", maxImagePixels)
					return newBadRequestError("image_pixels_limit_exceeded", "Image pixel limit exceeded.", fmt.Errorf("asset %s exceeded image pixel limit", ref.Href))
				}

				if maxImageLongEdge > 0 && metrics.longEdge > maxImageLongEdge {
					slog.Warn("extract: image long edge limit exceeded", "filename", filename, "href", ref.Href, "longEdge", metrics.longEdge, "maxLongEdge", maxImageLongEdge)
					return newBadRequestError("image_long_edge_limit_exceeded", "Image long edge limit exceeded.", fmt.Errorf("asset %s exceeded image long edge limit", ref.Href))
				}
			}

			if err := ctx.Err(); err != nil {
				return newRequestTimeoutError(err)
			}

			return nil
		})
	}

	if err := eg.Wait(); err != nil {
		if _, ok := asRequestError(err); ok {
			return err
		}
		slog.Error("extract: checks failed", "filename", filename, "error", err)
		return &requestError{
			status:  http.StatusInternalServerError,
			code:    "extract_images_failed",
			message: "Failed to extract images.",
			err:     err,
		}
	}

	return nil
}

func writeExtractArchive(ctx context.Context, w io.Writer, filename string, refs []epub.SpineImageReference) error {
	zw := zip.NewWriter(w)

	for _, ref := range refs {
		if err := ctx.Err(); err != nil {
			slog.Warn("extract: request canceled during zip stream", "filename", filename, "error", err)
			return err
		}

		zf, err := zw.Create(ref.Href)
		if err != nil {
			slog.Error("extract: failed to create zip entry", "filename", filename, "href", ref.Href, "error", err)
			return err
		}

		rc, err := ref.Asset.Open()
		if err != nil {
			slog.Error("extract: failed to open asset", "filename", filename, "href", ref.Href, "error", err)
			return err
		}

		if err := copyExtractImage(ctx, zf, rc, int64(ref.Asset.Size)); err != nil {
			_ = rc.Close()
			if ctxErr := ctx.Err(); ctxErr != nil {
				slog.Warn("extract: request canceled while streaming zip", "filename", filename, "href", ref.Href, "error", ctxErr)
				return ctxErr
			}
			slog.Error("extract: failed to write zip entry", "filename", filename, "href", ref.Href, "error", err)
			return err
		}

		if err := rc.Close(); err != nil {
			slog.Error("extract: failed to close asset", "filename", filename, "href", ref.Href, "error", err)
			return err
		}
	}

	if err := zw.Close(); err != nil {
		slog.Error("extract: failed to finalize zip", "filename", filename, "error", err)
		return err
	}

	return nil
}

func getFileSize(file io.Seeker) (int64, error) {
	currentPos, err := file.Seek(0, io.SeekCurrent)
	if err != nil {
		return 0, err
	}

	endPos, err := file.Seek(0, io.SeekEnd)
	if err != nil {
		return 0, err
	}

	if _, err := file.Seek(currentPos, io.SeekStart); err != nil {
		return 0, err
	}

	return endPos, nil
}

func getAssetImageMetrics(asset *epub.Asset) (imageMetrics, error) {
	if asset == nil {
		return imageMetrics{}, fmt.Errorf("asset is nil")
	}

	if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(asset.MimeType)), "image/") {
		return imageMetrics{}, nil
	}

	rc, err := asset.Open()
	if err != nil {
		return imageMetrics{}, err
	}
	defer func() { _ = rc.Close() }()

	config, _, err := image.DecodeConfig(rc)
	if err != nil {
		return imageMetrics{}, err
	}

	return toImageMetrics(config), nil
}

func toImageMetrics(config image.Config) imageMetrics {
	longEdge := int64(config.Width)
	if config.Height > config.Width {
		longEdge = int64(config.Height)
	}

	return imageMetrics{
		pixels:   int64(config.Width) * int64(config.Height),
		longEdge: longEdge,
	}
}
