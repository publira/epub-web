// Package extract validates EPUBs and provides their spine images and ZIP archives.
package extract

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"log/slog"
	"strings"
	"sync"

	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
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
)

type imageMetrics struct {
	pixels   int64
	longEdge int64
}

type Book struct {
	Images           []Image
	ReadingDirection string
	SpreadStartIndex int
	Title            string
}

type Image struct {
	Href     string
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
		slog.Error("extract: failed to get file size")
		return nil, fmt.Errorf("%w: %w", ErrReadSize, err)
	}

	doc, err := decodeExtractBook(ctx, file, size)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		slog.Warn("extract: failed to decode epub")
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
		slog.Error("extract: failed to extract images")
		return nil, fmt.Errorf("%w: %w", ErrSpineImages, err)
	}

	if err := validateExtractRefs(ctx, refs); err != nil {
		return nil, err
	}

	readingDirection := normalizeReadingDirection(doc.Direction)

	images := make([]Image, len(refs))
	for i, ref := range refs {
		images[i] = Image{
			Href: ref.Href, MIMEType: ref.Asset.MimeType, Size: int64(ref.Asset.Size), open: ref.Asset.Open,
		}
	}
	return &Book{
		Images:           images,
		ReadingDirection: readingDirection,
		SpreadStartIndex: findSpreadStartIndex(refs, readingDirection),
		Title:            extractDocumentTitle(doc),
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

func validateExtractRefs(ctx context.Context, refs []epub.SpineImageReference) error {
	maxAssetSize := config.MaxAssetBytes()
	maxImagePixels := config.MaxImagePixels()
	maxImageLongEdge := config.MaxImageLongEdge()
	var metricsCache sync.Map

	var eg errgroup.Group
	eg.SetLimit(config.Workers())

	for _, ref := range refs {
		eg.Go(func() error {
			if err := ctx.Err(); err != nil {
				return err
			}

			assetSize := int64(ref.Asset.Size)
			if maxAssetSize > 0 && assetSize > maxAssetSize {
				slog.Warn("extract: asset size limit exceeded", "assetSize", assetSize, "maxAssetSize", maxAssetSize)
				return fmt.Errorf("%w: %s", ErrAssetSize, ref.Href)
			}

			if maxImagePixels > 0 || maxImageLongEdge > 0 {
				var metrics imageMetrics

				if cached, ok := metricsCache.Load(ref.Href); ok {
					metrics = cached.(imageMetrics)
				} else {
					decodedMetrics, pixelErr := getAssetImageMetrics(ref.Asset)
					if pixelErr != nil {
						slog.Warn("extract: failed to decode image dimensions")
						return fmt.Errorf("%w: %w", ErrImageDimensions, pixelErr)
					}

					metrics = decodedMetrics
					metricsCache.Store(ref.Href, metrics)
				}

				if maxImagePixels > 0 && metrics.pixels > maxImagePixels {
					slog.Warn("extract: image pixels limit exceeded", "pixels", metrics.pixels, "maxPixels", maxImagePixels)
					return fmt.Errorf("%w: %s", ErrImagePixels, ref.Href)
				}

				if maxImageLongEdge > 0 && metrics.longEdge > maxImageLongEdge {
					slog.Warn("extract: image long edge limit exceeded", "longEdge", metrics.longEdge, "maxLongEdge", maxImageLongEdge)
					return fmt.Errorf("%w: %s", ErrImageLongEdge, ref.Href)
				}
			}

			if err := ctx.Err(); err != nil {
				return err
			}

			return nil
		})
	}

	return eg.Wait()
}

// WriteZIP writes the images in spine order with their EPUB paths.
func (b *Book) WriteZIP(ctx context.Context, w io.Writer) error {
	zw := zip.NewWriter(w)

	for _, image := range b.Images {
		if err := ctx.Err(); err != nil {
			slog.Warn("extract: request canceled during zip stream")
			return err
		}

		zf, err := zw.Create(image.Href)
		if err != nil {
			slog.Error("extract: failed to create zip entry")
			return err
		}

		rc, err := image.open()
		if err != nil {
			slog.Error("extract: failed to open asset")
			return err
		}

		if err := copyImage(ctx, zf, rc, image.Size); err != nil {
			_ = rc.Close()
			if ctxErr := ctx.Err(); ctxErr != nil {
				slog.Warn("extract: request canceled while streaming zip")
				return ctxErr
			}
			slog.Error("extract: failed to write zip entry")
			return err
		}

		if err := rc.Close(); err != nil {
			slog.Error("extract: failed to close asset")
			return err
		}
	}

	if err := zw.Close(); err != nil {
		slog.Error("extract: failed to finalize zip")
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

// SelectionImage is an already-extracted image to include in a selection ZIP.
type SelectionImage struct {
	Name   string
	Size   int64
	Reader io.Reader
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
