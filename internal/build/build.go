// Package build prepares and encodes EPUBs from ordered images.
package build

import (
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"io"
	"log/slog"
	"math"
	"os"

	_ "image/gif"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/cbz"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/logging"
	"github.com/publira/epub-web/internal/publication"
	_ "golang.org/x/image/webp"
	"golang.org/x/sync/errgroup"
)

var (
	ErrNoImages           = errors.New("no images provided")
	ErrPageLimit          = errors.New("page limit exceeded")
	ErrLayout             = errors.New("invalid layout")
	ErrSpread             = errors.New("invalid spread")
	ErrSplitPolicy        = errors.New("invalid split policy")
	ErrImageOptions       = errors.New("invalid image options")
	ErrViewportMode       = errors.New("invalid viewport mode")
	ErrViewportDimensions = errors.New("invalid viewport dimensions")
	ErrOutputFormat       = errors.New("invalid output format")
	ErrRasterMode         = errors.New("invalid raster normalization mode")
	ErrAssetSize          = errors.New("asset size limit exceeded")
	ErrImagePixels        = errors.New("image pixel limit exceeded")
	ErrImageLongEdge      = errors.New("image long edge limit exceeded")
	ErrImageDimensions    = errors.New("failed to parse image dimensions")
	ErrAddImage           = errors.New("failed to add image")
)

// Image is an input in the requested reading order. Reader must stay open
// until EPUB encoding finishes.
type Image struct {
	Name   string
	Size   int64
	Reader io.ReaderAt
}

// Book holds a prepared EPUB and any temporary files needed to encode it.
type Book struct {
	doc     *epub.Document
	scratch *buildScratch
	archive *buildScratch
	Profile *ProfileReport
}

// Prepare validates the images and prepares a book for encoding. A zero
// scratchLimit allows unlimited scratch bytes. Call Close after encoding.
func Prepare(ctx context.Context, opts Options, images []Image, scratchLimit int64) (book *Book, err error) {
	scratch := &buildScratch{ctx: ctx, limit: scratchLimit}
	defer func() {
		if book == nil {
			scratch.close()
		}
	}()
	doc, err := buildDocument(ctx, opts, images, scratch)
	if err != nil {
		return nil, err
	}
	prepared := &Book{doc: doc, scratch: scratch}
	if opts.Profile != "" && opts.Profile != "none" {
		if err := prepared.validateProfile(ctx, opts.Profile, scratchLimit); err != nil {
			return nil, err
		}
	}
	return prepared, nil
}

func (b *Book) WriteEPUB(w io.Writer) error {
	if b.archive != nil {
		reader := io.NewSectionReader(buildReader{b.archive.ctx, b.archive.file}, 0, b.archive.size)
		_, err := io.Copy(w, reader)
		return err
	}
	return epub.Encode(w, b.doc)
}

// WriteCBZ writes the image of every page in spine order, blank pages and both
// halves of split images included.
func (b *Book) WriteCBZ(w io.Writer) error {
	refs, err := b.doc.ExtractReferencedImagesFromSpine()
	if err != nil {
		return err
	}
	pages := make([]cbz.Page, len(refs))
	for i, ref := range refs {
		pages[i] = cbz.Page{MIMEType: ref.Asset.MimeType, Size: int64(ref.Asset.Size), Open: ref.Asset.Open}
	}
	return cbz.Write(b.scratch.ctx, w, pages)
}

func (b *Book) Close() {
	b.scratch.close()
	if b.archive != nil {
		b.archive.close()
	}
}

type buildImageInfo struct {
	size   image.Point
	format string
}

func buildDocument(ctx context.Context, req Options, images []Image, scratch *buildScratch) (*epub.Document, error) {
	options, err := validateBuildOptions(req, len(images))
	if err != nil {
		return nil, err
	}
	sources, err := validateBuildImages(ctx, images, options.limits)
	if err != nil {
		return nil, err
	}
	plan, pageCount, err := planBuildPages(sources, options.spread, req)
	if err != nil {
		return nil, err
	}
	if err := ValidatePageCount(pageCount); err != nil {
		return nil, err
	}
	var blankCanvas image.Point
	mode, viewport := options.viewportMode, options.viewport
	if mode == "auto" || (mode == "original" && len(req.BlankPages) > 0) {
		blankCanvas = automaticBuildViewport(plan)
	}
	if mode == "auto" {
		viewport = blankCanvas
	}
	if mode == "manual" {
		blankCanvas = viewport
	}

	doc := &epub.Document{
		Metadata:  req.Metadata.EPUB(req.Title, req.Language, req.Authors),
		Direction: req.Direction,
		Layout:    options.layout,
	}
	if !req.Cover {
		// An empty CoverAssetID makes epub.Encode use the first image.
		// An explicit ID that matches no generated asset suppresses that fallback.
		doc.Metadata.CoverAssetID = "no-cover"
	}
	var firstPages []*epub.Page
	if len(req.Chapters) > 0 {
		firstPages = make([]*epub.Page, len(images))
	}
	for _, entry := range plan {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		firstPage := len(doc.Pages)
		var err error
		if entry.blank {
			err = addBlankBuildPage(doc, entry, blankCanvas, viewport, options.quality, scratch)
		} else {
			input := images[entry.imageIndex]
			input.Reader = buildReader{ctx, input.Reader}
			err = addBuildImage(doc, input, sources[entry.imageIndex], entry, viewport, req.NormalizeRaster, options.quality, scratch)
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			var fallback string
			var pathErr *os.PathError
			switch {
			case errors.Is(err, ErrAssetSize):
				fallback = "asset_size_limit_exceeded"
			case errors.Is(err, ErrScratchLimit):
				fallback = "scratch_limit_exceeded"
			case errors.Is(err, ErrImagePixels):
				fallback = "image_pixel_limit_exceeded"
			case errors.Is(err, ErrImageLongEdge):
				fallback = "image_long_edge_limit_exceeded"
			case errors.As(err, &pathErr):
				fallback = "file_operation_failure"
			}
			preserveError := fallback != ""
			if !preserveError {
				fallback = "page_processing_failure"
			}
			errorClass := logging.ErrorClass(err, fallback)
			if entry.blank {
				slog.Warn("build: failed to add blank page", "operation", "add_blank_page", "page_index", firstPage,
					"error_class", errorClass)
			} else {
				slog.Warn("build: failed to add image", "operation", "add_image", "input_index", entry.imageIndex,
					"error_class", errorClass)
			}
			if preserveError {
				return nil, err
			}
			return nil, fmt.Errorf("%w: %w", ErrAddImage, err)
		}
		if firstPages != nil && !entry.blank {
			firstPages[entry.imageIndex] = doc.Pages[firstPage]
		}
	}
	doc.TOC = publication.BuildTOC(req.Chapters, firstPages)
	return doc, nil
}

func validateBuildImages(ctx context.Context, images []Image, limits buildDimensionLimits) ([]buildImageInfo, error) {
	maxAssetSize := config.MaxAssetBytes()
	sources := make([]buildImageInfo, len(images))
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(config.Workers())
	for i, input := range images {
		// The first failure cancels the group as well as the request does.
		if groupCtx.Err() != nil {
			break
		}
		group.Go(func() error {
			if err := groupCtx.Err(); err != nil {
				return err
			}
			if maxAssetSize > 0 && input.Size > maxAssetSize {
				slog.Warn("build: asset size limit exceeded", "assetSize", input.Size, "maxAssetSize", maxAssetSize)
				return fmt.Errorf("%w: %s", ErrAssetSize, input.Name)
			}
			reader := io.NewSectionReader(buildReader{groupCtx, input.Reader}, 0, input.Size)
			cfg, format, err := image.DecodeConfig(reader)
			if groupCtx.Err() != nil {
				return groupCtx.Err()
			}
			errorClass := "image_config_failure"
			if err == nil && (cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > math.MaxInt32 || cfg.Height > math.MaxInt32) {
				err = fmt.Errorf("unsupported image dimensions: %d × %d", cfg.Width, cfg.Height)
				errorClass = "unsupported_dimensions"
			}
			if err != nil {
				slog.Warn("build: failed to decode image dimensions", "operation", "decode_image_config", "input_index", i,
					"error_class", logging.ErrorClass(err, errorClass))
				return fmt.Errorf("%w: %w", ErrImageDimensions, err)
			}
			size := image.Pt(cfg.Width, cfg.Height)
			if err := limits.validate(size, input.Name); err != nil {
				return err
			}
			sources[i] = buildImageInfo{size, format}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return nil, err
	}
	// Images skipped by a cancellation leave no error in the group.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return sources, nil
}

func addBlankBuildPage(doc *epub.Document, plan buildImagePlan, canvas, viewport image.Point, quality imageQuality, scratch *buildScratch) error {
	size := quality.resize(canvas)
	if err := validateGeneratedBuildCanvas(size, "blank page"); err != nil {
		return err
	}
	background := plan.background
	if background == nil {
		background = color.White
	}
	img := image.NewPaletted(image.Rectangle{Max: size}, color.Palette{background})
	format := "png"
	if quality.format == "jpeg" {
		format = "jpeg"
	}
	return addEncodedBuildPage(doc, img, format, quality.jpeg, plan.pages[0].spread, viewport, false, scratch)
}

func addBuildImage(doc *epub.Document, input Image, source buildImageInfo, plan buildImagePlan, viewport image.Point, normalizeRaster bool, quality imageQuality, scratch *buildScratch) error {
	var canvas image.Point
	if normalizeRaster || plan.background != nil {
		canvas = viewport
	}
	split := len(plan.pages) == 2
	edited := plan.rotation != 0 || plan.background != nil
	if !split && !edited {
		if _, format := quality.planRaster(source, plan.pages[0].dimensions, false, canvas); format == "" {
			return addBuildPage(doc, input.Reader, input.Size, plan.pages[0].spread, viewport, plan.cover)
		}
	}

	decodeLimit := buildDimensionLimits{pixels: maxBuildRasterPixels}
	if err := decodeLimit.validate(source.size, input.Name); err != nil {
		return err
	}
	img, _, err := image.Decode(io.NewSectionReader(input.Reader, 0, input.Size))
	if err != nil {
		return err
	}
	// The decoder can finish from buffered input after a cancellation.
	if err := scratch.ctx.Err(); err != nil {
		return err
	}
	if source.format == "gif" {
		img = placeBuildGIFFrame(img, source.size)
	}
	img = rotateBuildRaster(img, plan.rotation)
	pageImages := []image.Image{img}
	if split {
		pageImages, err = splitBuildImage(img, plan.pages[0].spread)
		if err != nil {
			return err
		}
	}

	for i, pageImage := range pageImages {
		if err := scratch.ctx.Err(); err != nil {
			return err
		}
		page := plan.pages[i]
		size, format := quality.planRaster(source, page.dimensions, split || edited, canvas)
		if plan.background != nil {
			if err := validateGeneratedBuildCanvas(size, input.Name); err != nil {
				return err
			}
		}
		if plan.background != nil || size != page.dimensions || (format == "jpeg" && source.format != "jpeg") {
			background := plan.background
			if background == nil && (format == "jpeg" || (quality.jpeg == 0 && normalizeRaster)) {
				background = color.White
			}
			pageImage = renderBuildRaster(pageImage, size, canvas != (image.Point{}), background)
		}
		if err := addEncodedBuildPage(doc, pageImage, format, quality.jpeg, page.spread, viewport, plan.cover, scratch); err != nil {
			return err
		}
	}

	if plan.cover && quality.jpeg == 0 && !edited {
		// Original quality keeps the original cover asset for thumbnails
		// when normalization rewrites the spine image.
		_, asset, err := doc.AddAsset("image/"+source.format, input.Reader, input.Size)
		if err != nil {
			return err
		}
		doc.Metadata.CoverAssetID = asset.ID
	}
	return nil
}

func splitBuildImage(img image.Image, firstSpread string) ([]image.Image, error) {
	split, ok := img.(interface {
		SubImage(image.Rectangle) image.Image
	})
	if !ok {
		return nil, fmt.Errorf("image type %T does not support SubImage", img)
	}
	bounds := img.Bounds()
	midX := bounds.Min.X + bounds.Dx()/2
	left := split.SubImage(image.Rect(bounds.Min.X, bounds.Min.Y, midX, bounds.Max.Y))
	right := split.SubImage(image.Rect(midX, bounds.Min.Y, bounds.Max.X, bounds.Max.Y))
	if firstSpread == "right" {
		return []image.Image{right, left}, nil
	}
	return []image.Image{left, right}, nil
}

func addBuildPage(doc *epub.Document, reader io.ReaderAt, size int64, spread string, viewport image.Point, cover bool) error {
	if cover {
		// The submitted spine order is authoritative, so a later image can be
		// the cover.
		if viewport == (image.Point{}) {
			_, _, err := doc.AddCoverPageWithAsset(reader, size, "center")
			return err
		}
		_, _, err := doc.AddCoverPageWithAssetViewport(reader, size, viewport.X, viewport.Y, "center")
		return err
	}
	if viewport == (image.Point{}) {
		_, _, err := doc.AddPageWithAsset(reader, size, spread)
		return err
	}
	_, _, err := doc.AddPageWithAssetViewport(reader, size, viewport.X, viewport.Y, spread)
	return err
}
