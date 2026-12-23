// Package extract validates EPUBs and provides their spine images and ZIP archives.
package extract

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"log/slog"
	"math"
	"strings"
	"sync"

	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/cbz"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/logging"
	"github.com/publira/epub-web/internal/publication"
	_ "golang.org/x/image/webp"
	"golang.org/x/sync/errgroup"
)

var (
	ErrReadSize        = errors.New("failed to read EPUB size")
	ErrInvalidEPUB     = errors.New("invalid EPUB")
	ErrSpineImages     = errors.New("failed to extract spine images")
	ErrPageLimit       = errors.New("page limit exceeded")
	ErrAssetSize       = errors.New("asset size limit exceeded")
	ErrImagePixels     = errors.New("image pixel limit exceeded")
	ErrImageLongEdge   = errors.New("image long edge limit exceeded")
	ErrImageDimensions = errors.New("failed to parse image dimensions")
	ErrImageFormat     = errors.New("unsupported image format")
)

// imageTypes maps the formats image.DecodeConfig identifies to the content
// types extracted images are stored and reported with. The type an EPUB
// declares is never used: it could name any media type, such as text/html or
// image/svg+xml, and storage would serve the image as that type.
var imageTypes = map[string]string{
	"gif":  "image/gif",
	"jpeg": "image/jpeg",
	"png":  "image/png",
	"webp": "image/webp",
}

type imageMetrics struct {
	pixels   int64
	longEdge int64
}

type imageInfo struct {
	imageMetrics
	mimeType string
}

type Metadata struct {
	publication.Metadata
	Title    string `json:"title,omitempty"`
	Language string `json:"language,omitempty"`
	Layout   string `json:"layout"`
	Omitted  bool   `json:"omitted,omitempty"`
}

type Viewport struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

type PageSettings struct {
	Viewport  *Viewport `json:"viewport,omitempty"`
	Cover     bool      `json:"cover,omitempty"`
	Placement string    `json:"placement,omitempty"`
}

type Book struct {
	Metadata         Metadata
	Chapters         []publication.Chapter
	Images           []Image
	ReadingDirection string
	SpreadStartIndex int
	Title            string
}

type Image struct {
	PageSettings
	Href string
	// MIMEType is identified from the image content, never taken from the
	// EPUB, and is always one of the supported raster formats.
	MIMEType string
	Size     int64
	open     func() (io.ReadCloser, error)
}

// Write copies one image without altering its contents.
func (i Image) Write(ctx context.Context, out io.Writer) error {
	rc, err := i.open()
	if err != nil {
		return err
	}
	defer func() { _ = rc.Close() }()
	return copyImage(ctx, out, rc, i.Size)
}

type Input interface {
	io.ReaderAt
	io.Seeker
}

// Open validates an EPUB and returns its images in spine order. Keep the
// input open until all image and ZIP writes have finished.
func Open(ctx context.Context, file Input) (*Book, error) {
	size, err := getFileSize(file)
	if err != nil {
		slog.Error("extract: failed to get file size", "operation", "seek_epub",
			"error_class", logging.ErrorClass(err, "seek_failure"))
		return nil, fmt.Errorf("%w: %w", ErrReadSize, err)
	}

	doc, err := decodeExtractBook(ctx, file, size)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		slog.Warn("extract: failed to decode epub", "operation", "decode_epub",
			"error_class", logging.ErrorClass(err, "invalid_epub"))
		return nil, fmt.Errorf("%w: %w", ErrInvalidEPUB, err)
	}

	maxPages := config.MaxPages()
	if maxPages > 0 && len(doc.Pages) > maxPages {
		slog.Warn("extract: too many pages", "pages", len(doc.Pages), "maxPages", maxPages)
		return nil, fmt.Errorf("%w: %d pages exceeds %d", ErrPageLimit, len(doc.Pages), maxPages)
	}

	refs, err := collectExtractRefs(ctx, doc)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(err, errExtractBounds) {
			return nil, fmt.Errorf("%w: %w", ErrInvalidEPUB, err)
		}
		slog.Error("extract: failed to extract images", "operation", "collect_spine_images",
			"error_class", logging.ErrorClass(err, "spine_image_failure"))
		return nil, fmt.Errorf("%w: %w", ErrSpineImages, err)
	}

	mimeTypes, err := validateExtractRefs(ctx, refs)
	if err != nil {
		return nil, err
	}

	readingDirection := normalizeReadingDirection(doc.Direction)

	images := make([]Image, len(refs))
	pageCounts := make(map[*epub.Page]int)
	cover := -1
	for i, ref := range refs {
		pageCounts[ref.Page]++
		if cover < 0 && doc.Metadata.CoverAssetID != "" && ref.Asset.ID == doc.Metadata.CoverAssetID {
			cover = i
		}
	}
	for i, ref := range refs {
		images[i] = Image{
			Href: ref.Href, MIMEType: mimeTypes[i], Size: int64(ref.Asset.Size), open: ref.Asset.Open,
		}
		// A source page containing several images has no single output page
		// to which its placement can apply.
		if ref.Page != nil && pageCounts[ref.Page] == 1 {
			if doc.IsPrePaginated() && ref.Page.Width > 0 && ref.Page.Height > 0 &&
				ref.Page.Width <= math.MaxInt32 && ref.Page.Height <= math.MaxInt32 {
				images[i].Viewport = &Viewport{ref.Page.Width, ref.Page.Height}
			}
			switch spread := ref.Page.Spread; spread {
			case "left", "right", "center":
				images[i].Placement = spread
			}
			if cover < 0 && ref.Page.Type == epub.PageTypeCover {
				cover = i
			}
		}
	}
	if cover >= 0 {
		images[cover].Cover = true
	}
	title := extractDocumentTitle(doc)
	metadata := extractMetadata(doc)

	return &Book{
		Images:           images,
		ReadingDirection: readingDirection,
		SpreadStartIndex: findSpreadStartIndex(refs, readingDirection),
		Title:            title,
		Metadata:         metadata,
		Chapters:         extractChapters(doc, refs),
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

// validateExtractRefs checks every image against the limits and returns the
// content type identified from each one, in the order of refs.
func validateExtractRefs(ctx context.Context, refs []epub.SpineImageReference) ([]string, error) {
	maxAssetSize := config.MaxAssetBytes()
	maxImagePixels := config.MaxImagePixels()
	maxImageLongEdge := config.MaxImageLongEdge()
	var infoCache sync.Map
	mimeTypes := make([]string, len(refs))

	eg, groupCtx := errgroup.WithContext(ctx)
	eg.SetLimit(config.Workers())

	for i, ref := range refs {
		// The first failure cancels the group as well as the request does.
		if groupCtx.Err() != nil {
			break
		}
		eg.Go(func() error {
			if err := groupCtx.Err(); err != nil {
				return err
			}

			assetSize := int64(ref.Asset.Size)
			if maxAssetSize > 0 && assetSize > maxAssetSize {
				slog.Warn("extract: asset size limit exceeded", "assetSize", assetSize, "maxAssetSize", maxAssetSize)
				return fmt.Errorf("%w: %s", ErrAssetSize, ref.Href)
			}

			var info imageInfo
			if cached, ok := infoCache.Load(ref.Href); ok {
				info = cached.(imageInfo)
			} else {
				decodedInfo, err := getAssetImageInfo(groupCtx, ref.Asset)
				if err != nil {
					// The decoder reports an interrupted read as an unknown format.
					if ctxErr := groupCtx.Err(); ctxErr != nil {
						return ctxErr
					}
					if errors.Is(err, ErrImageFormat) {
						slog.Warn("extract: unsupported image format", "operation", "decode_image_config", "input_index", i)
						return fmt.Errorf("%w: %s", err, ref.Href)
					}
					slog.Warn("extract: failed to decode image dimensions", "operation", "decode_image_config", "input_index", i,
						"error_class", logging.ErrorClass(err, "image_config_failure"))
					return fmt.Errorf("%w: %w", ErrImageDimensions, err)
				}

				info = decodedInfo
				infoCache.Store(ref.Href, info)
			}
			mimeTypes[i] = info.mimeType

			if maxImagePixels > 0 && info.pixels > maxImagePixels {
				slog.Warn("extract: image pixels limit exceeded", "pixels", info.pixels, "maxPixels", maxImagePixels)
				return fmt.Errorf("%w: %s", ErrImagePixels, ref.Href)
			}

			if maxImageLongEdge > 0 && info.longEdge > maxImageLongEdge {
				slog.Warn("extract: image long edge limit exceeded", "longEdge", info.longEdge, "maxLongEdge", maxImageLongEdge)
				return fmt.Errorf("%w: %s", ErrImageLongEdge, ref.Href)
			}

			return groupCtx.Err()
		})
	}

	if err := eg.Wait(); err != nil {
		return nil, err
	}
	// Images skipped by a cancellation leave no error in the group.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return mimeTypes, nil
}

// WriteZIP writes the images in spine order with their EPUB paths.
func (b *Book) WriteZIP(ctx context.Context, w io.Writer) error {
	return b.writeZIP(ctx, w, false)
}

const manifestPath = "epub-web.json"

type manifestImage struct {
	PageSettings
	Path     string `json:"path"`
	MimeType string `json:"mimeType"`
}

func (b *Book) WriteMetadataZIP(ctx context.Context, w io.Writer) error {
	return b.writeZIP(ctx, w, true)
}

func (b *Book) writeZIP(ctx context.Context, w io.Writer, withMetadata bool) error {
	zw := zip.NewWriter(w)
	if withMetadata {
		manifest, err := zw.Create(manifestPath)
		if err != nil {
			return err
		}
		images := make([]manifestImage, len(b.Images))
		for i, image := range b.Images {
			images[i] = manifestImage{image.PageSettings, image.Href, image.MIMEType}
		}
		if err := json.NewEncoder(manifest).Encode(struct {
			Metadata         Metadata              `json:"metadata"`
			Chapters         []publication.Chapter `json:"chapters,omitempty"`
			Images           []manifestImage       `json:"images"`
			ReadingDirection string                `json:"readingDirection"`
			SpreadStartIndex int                   `json:"spreadStartIndex"`
		}{b.Metadata, b.Chapters, images, b.ReadingDirection, b.SpreadStartIndex}); err != nil {
			return err
		}
	}

	for i, image := range b.Images {
		if err := ctx.Err(); err != nil {
			slog.Warn("extract: request canceled during zip stream", "operation", "stream_zip", "input_index", i,
				"error_class", logging.ErrorClass(err, "interrupted"))
			return err
		}

		name := image.Href
		if withMetadata {
			// Numbered entries distinguish repeated spine references and keep
			// EPUB-controlled paths separate from the manifest.
			name = fmt.Sprintf("images/%d", i)
		}
		zf, err := zw.Create(name)
		if err != nil {
			slog.Error("extract: failed to create zip entry", "operation", "create_zip_entry", "input_index", i,
				"error_class", logging.ErrorClass(err, "zip_entry_failure"))
			return err
		}

		rc, err := image.open()
		if err != nil {
			slog.Error("extract: failed to open asset", "operation", "open_asset", "input_index", i,
				"error_class", logging.ErrorClass(err, "asset_open_failure"))
			return err
		}

		if err := copyImage(ctx, zf, rc, image.Size); err != nil {
			_ = rc.Close()
			if ctxErr := ctx.Err(); ctxErr != nil {
				slog.Warn("extract: request canceled while streaming zip", "operation", "stream_zip", "input_index", i,
					"error_class", logging.ErrorClass(ctxErr, "interrupted"))
				return ctxErr
			}
			slog.Error("extract: failed to write zip entry", "operation", "write_zip_entry", "input_index", i,
				"error_class", logging.ErrorClass(err, "zip_write_failure"))
			return err
		}

		if err := rc.Close(); err != nil {
			slog.Error("extract: failed to close asset", "operation", "close_asset", "input_index", i,
				"error_class", logging.ErrorClass(err, "asset_close_failure"))
			return err
		}
	}

	if err := zw.Close(); err != nil {
		slog.Error("extract: failed to finalize zip", "operation", "finalize_zip",
			"error_class", logging.ErrorClass(err, "zip_finalize_failure"))
		return err
	}

	return nil
}

func extractMetadata(doc *epub.Document) Metadata {
	bibliography, omitted := publication.FromEPUB(doc.Metadata)
	metadata := Metadata{
		Metadata: bibliography, Layout: doc.Layout.String(), Omitted: omitted,
		Title: strings.TrimSpace(doc.Metadata.Title), Language: strings.TrimSpace(doc.Metadata.Language),
	}
	if len(metadata.Title) > 4096 {
		metadata.Title = ""
		metadata.Omitted = true
	}
	if len(metadata.Language) > 255 {
		metadata.Language = ""
		metadata.Omitted = true
	}
	return metadata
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

// getAssetImageInfo reads the image header for its dimensions and identifies
// its format from the content, whatever type the EPUB declares.
func getAssetImageInfo(ctx context.Context, asset *epub.Asset) (imageInfo, error) {
	if asset == nil {
		return imageInfo{}, fmt.Errorf("asset is nil")
	}

	rc, err := asset.Open()
	if err != nil {
		return imageInfo{}, err
	}
	defer func() { _ = rc.Close() }()
	return decodeImageInfo(ctx, rc)
}

func decodeImageInfo(ctx context.Context, reader io.Reader) (imageInfo, error) {
	config, format, err := image.DecodeConfig(imageReader{ctx, reader})
	if errors.Is(err, image.ErrFormat) {
		return imageInfo{}, fmt.Errorf("%w: %w", ErrImageFormat, err)
	}
	if err != nil {
		return imageInfo{}, err
	}
	mimeType, ok := imageTypes[format]
	if !ok {
		return imageInfo{}, fmt.Errorf("%w: %s", ErrImageFormat, format)
	}

	return imageInfo{toImageMetrics(config), mimeType}, nil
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

func copyImage(ctx context.Context, out io.Writer, src io.Reader, size int64) error {
	n, err := io.Copy(out, io.LimitReader(imageReader{ctx, src}, size+1))
	if err == nil && n != size {
		return zip.ErrFormat
	}
	return err
}

type imageReader struct {
	context.Context
	io.Reader
}

func (r imageReader) Read(p []byte) (int, error) {
	if err := r.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}

// SelectionImage is an already-extracted image to include in a selection archive.
type SelectionImage struct {
	Name   string
	Size   int64
	Reader io.ReadSeeker
}

// WriteSelectionZIP stores the selected images with numbered names in the supplied order.
func WriteSelectionZIP(ctx context.Context, w io.Writer, images []SelectionImage) error {
	archive := zip.NewWriter(w)
	for i, image := range images {
		entry, err := archive.CreateHeader(&zip.FileHeader{
			Name: fmt.Sprintf("%03d-%s", i+1, image.Name), Method: zip.Store,
		})
		if err != nil {
			return err
		}
		if err := copyImage(ctx, entry, image.Reader, image.Size); err != nil {
			return err
		}
	}
	return archive.Close()
}

// WriteSelectionCBZ stores the selected images as comic pages in the supplied
// order, with the extension of the format identified from each image.
func WriteSelectionCBZ(ctx context.Context, w io.Writer, images []SelectionImage) error {
	pages := make([]cbz.Page, len(images))
	for i, image := range images {
		info, err := decodeImageInfo(ctx, image.Reader)
		if ctxErr := ctx.Err(); ctxErr != nil {
			return ctxErr
		}
		if err != nil {
			return err
		}
		pages[i] = cbz.Page{MIMEType: info.mimeType, Size: image.Size, Open: func() (io.ReadCloser, error) {
			_, err := image.Reader.Seek(0, io.SeekStart)
			return io.NopCloser(image.Reader), err
		}}
	}
	return cbz.Write(ctx, w, pages)
}
