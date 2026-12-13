package api

import (
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"math"
	"os"
	"strconv"
	"strings"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/storage"
	"golang.org/x/sync/errgroup"
)

// buildImage is an input in the requested reading order. Its reader must stay
// open through EPUB encoding. A storage transport can supply a spooled object.
type buildImage struct {
	name   string
	size   int64
	reader io.ReaderAt
}

type buildPage struct {
	dimensions image.Point
	spread     string
}

type buildImagePlan struct {
	pages []buildPage
	size  image.Point
	cover bool
}

// EPUB assets keep their readers until encoding finishes. Keep re-encoded
// images in a single temporary file so they do not accumulate in memory.
type buildScratch struct {
	ctx   context.Context
	file  *os.File
	size  int64
	limit int64
}

func (s *buildScratch) close() {
	if s.file != nil {
		_ = s.file.Close()
		_ = os.Remove(s.file.Name())
	}
}

func (s *buildScratch) Write(p []byte) (int, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	if s.limit > 0 && int64(len(p)) > s.limit-s.size {
		return 0, storage.ErrObjectTooLarge
	}
	if s.file == nil {
		file, err := os.CreateTemp("", "epub-web-build-*")
		if err != nil {
			return 0, err
		}
		s.file = file
	}
	n, err := s.file.Write(p)
	s.size += int64(n)
	return n, err
}

type buildReader struct {
	ctx context.Context
	io.ReaderAt
}

func (r buildReader) ReadAt(p []byte, offset int64) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.ReaderAt.ReadAt(p, offset)
}

func buildDocument(ctx context.Context, req BuildRequest, images []buildImage, scratch *buildScratch) (*epub.Document, error) {
	if len(images) == 0 {
		return nil, newBadRequestError("no_images_provided", "No images provided.", fmt.Errorf("no images provided"))
	}
	if err := validateBuildPageCount(len(images)); err != nil {
		return nil, err
	}

	layout, spread, err := normalizeAndValidateBuildOptions(req.Layout, req.Spread)
	if err != nil {
		return nil, err
	}
	mode, viewport, err := parseBuildViewport(req, layout)
	if err != nil {
		return nil, err
	}
	limits := buildDimensionLimits{config.MaxImagePixels(), config.MaxImageLongEdge()}
	if req.NormalizeRaster {
		if mode == "original" {
			return nil, newBadRequestError("invalid_raster_mode", "Raster normalization requires a uniform fixed-layout page size.",
				fmt.Errorf("raster normalization requested with layout %q and viewport mode %q", layout, req.ViewportMode))
		}
		// Keep raster allocations bounded even on deployments that disable
		// the configurable image limits.
		if limits.pixels == 0 || limits.pixels > maxBuildRasterPixels {
			limits.pixels = maxBuildRasterPixels
		}
		if mode == "manual" {
			if err := limits.validate(viewport, "raster canvas"); err != nil {
				return nil, err
			}
		}
	}
	dimensions, err := validateBuildImages(ctx, images, limits)
	if err != nil {
		return nil, err
	}
	plan, pageCount := planBuildPages(dimensions, spread, req.Direction, req.Cover)
	if err := validateBuildPageCount(pageCount); err != nil {
		return nil, err
	}
	if mode == "auto" {
		viewport = automaticBuildViewport(plan)
	}

	creators := make([]epub.Creator, 0, len(req.Authors))
	for _, name := range req.Authors {
		creators = append(creators, epub.Creator{Name: name})
	}
	doc := &epub.Document{
		Metadata:  epub.Metadata{Title: req.Title, Language: req.Language, Creators: creators},
		Direction: req.Direction,
		Layout:    layout,
	}
	for i, input := range images {
		if err := ctx.Err(); err != nil {
			return nil, newRequestTimeoutError(err)
		}
		input.reader = buildReader{ctx, input.reader}
		if err := addBuildImage(doc, input, plan[i], viewport, req.NormalizeRaster, scratch); err != nil {
			if ctx.Err() != nil {
				return nil, newRequestTimeoutError(ctx.Err())
			}
			var pathErr *os.PathError
			if _, ok := asRequestError(err); ok || errors.Is(err, storage.ErrObjectTooLarge) || errors.As(err, &pathErr) {
				return nil, err
			}
			slog.Warn("build: failed to add image")
			return nil, newBadRequestError("invalid_image", "Failed to add image.", err)
		}
	}
	return doc, nil
}

func parseBuildViewport(req BuildRequest, layout epub.LayoutType) (string, image.Point, error) {
	if layout != epub.LayoutPrePaginated {
		return "original", image.Point{}, nil
	}
	mode := strings.ToLower(strings.TrimSpace(req.ViewportMode))
	switch mode {
	case "", "auto":
		return "auto", image.Point{}, nil
	case "original":
		return mode, image.Point{}, nil
	case "manual":
		width, widthErr := strconv.ParseUint(strings.TrimSpace(req.ViewportWidth), 10, 31)
		height, heightErr := strconv.ParseUint(strings.TrimSpace(req.ViewportHeight), 10, 31)
		if widthErr == nil && heightErr == nil && width > 0 && height > 0 {
			return mode, image.Pt(int(width), int(height)), nil
		}
		return "", image.Point{}, newBadRequestError("invalid_viewport_dimensions",
			"Viewport width and height must be integers between 1 and 2147483647.",
			fmt.Errorf("invalid viewport dimensions %q × %q", req.ViewportWidth, req.ViewportHeight))
	default:
		return "", image.Point{}, newBadRequestError("invalid_viewport_mode",
			"Invalid viewport mode.", fmt.Errorf("unsupported viewport mode: %q", req.ViewportMode))
	}
}

func validateBuildPageCount(count int) error {
	if maxPages := config.MaxPages(); maxPages > 0 && count > maxPages {
		slog.Warn("build: too many pages", "pages", count, "maxPages", maxPages)
		return newBadRequestError("page_limit_exceeded", "Page limit exceeded.", fmt.Errorf("page count %d exceeded max pages %d", count, maxPages))
	}
	return nil
}

type buildDimensionLimits struct {
	pixels   int64
	longEdge int64
}

func (limits buildDimensionLimits) validate(size image.Point, name string) error {
	pixels := int64(size.X) * int64(size.Y)
	longEdge := int64(max(size.X, size.Y))
	if limits.pixels > 0 && pixels > limits.pixels {
		slog.Warn("build: image pixels limit exceeded", "pixels", pixels, "maxPixels", limits.pixels)
		return newBadRequestError("image_pixels_limit_exceeded", "Image pixel limit exceeded.", fmt.Errorf("%s exceeded image pixel limit", name))
	}
	if limits.longEdge > 0 && longEdge > limits.longEdge {
		slog.Warn("build: image long edge limit exceeded", "longEdge", longEdge, "maxLongEdge", limits.longEdge)
		return newBadRequestError("image_long_edge_limit_exceeded", "Image long edge limit exceeded.", fmt.Errorf("%s exceeded image long edge limit", name))
	}
	return nil
}

func validateBuildImages(ctx context.Context, images []buildImage, limits buildDimensionLimits) ([]image.Point, error) {
	maxAssetSize := config.MaxAssetBytes()
	dimensions := make([]image.Point, len(images))
	var group errgroup.Group
	group.SetLimit(config.Workers())
	for i, input := range images {
		group.Go(func() error {
			if err := ctx.Err(); err != nil {
				return newRequestTimeoutError(err)
			}
			if maxAssetSize > 0 && input.size > maxAssetSize {
				slog.Warn("build: asset size limit exceeded", "assetSize", input.size, "maxAssetSize", maxAssetSize)
				return newBadRequestError("asset_size_limit_exceeded", "Asset size limit exceeded.", fmt.Errorf("asset %s exceeded size limit", input.name))
			}
			reader := io.NewSectionReader(buildReader{ctx, input.reader}, 0, input.size)
			cfg, _, err := image.DecodeConfig(reader)
			if ctx.Err() != nil {
				return newRequestTimeoutError(ctx.Err())
			}
			if err == nil && (cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > math.MaxInt32 || cfg.Height > math.MaxInt32) {
				err = fmt.Errorf("unsupported image dimensions: %d × %d", cfg.Width, cfg.Height)
			}
			if err != nil {
				slog.Warn("build: failed to decode image dimensions")
				return newBadRequestError("invalid_image", "Failed to parse image dimensions.", err)
			}
			size := image.Pt(cfg.Width, cfg.Height)
			if err := limits.validate(size, input.name); err != nil {
				return err
			}
			dimensions[i] = size
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return nil, err
	}
	return dimensions, nil
}

func planBuildPages(dimensions []image.Point, spread, direction string, cover bool) ([]buildImagePlan, int) {
	plan := make([]buildImagePlan, len(dimensions))
	bodyCount := 0
	for i, size := range dimensions {
		switch {
		case cover && i == 0:
			plan[i] = buildImagePlan{cover: true, pages: []buildPage{{size, "center"}}}
		case size.X > size.Y:
			leftWidth := size.X / 2
			pages := []buildPage{
				{image.Pt(leftWidth, size.Y), "left"},
				{image.Pt(size.X-leftWidth, size.Y), "right"},
			}
			if direction != "ltr" {
				pages[0], pages[1] = pages[1], pages[0]
			}
			plan[i] = buildImagePlan{pages: pages}
			bodyCount += 2
		default:
			plan[i] = buildImagePlan{pages: []buildPage{{size, calculatePageSpread(bodyCount, spread)}}}
			bodyCount++
		}
		plan[i].size = size
	}
	if cover {
		bodyCount++
	}
	return plan, bodyCount
}

func automaticBuildViewport(plan []buildImagePlan) image.Point {
	counts := make(map[image.Point]int)
	for _, input := range plan {
		if input.cover {
			continue
		}
		for _, page := range input.pages {
			counts[page.dimensions]++
		}
	}

	// Count first, then walk in spine order so a tie goes to the first page.
	viewport := plan[0].pages[0].dimensions
	best := 0
	for _, input := range plan {
		if input.cover {
			continue
		}
		for _, page := range input.pages {
			if count := counts[page.dimensions]; count > best {
				best = count
				viewport = page.dimensions
			}
		}
	}
	return viewport
}

func addBuildImage(doc *epub.Document, input buildImage, plan buildImagePlan, viewport image.Point, normalizeRaster bool, scratch *buildScratch) error {
	if len(plan.pages) == 1 && (!normalizeRaster || plan.pages[0].dimensions == viewport) {
		return addBuildPage(doc, input.reader, input.size, plan.pages[0].spread, viewport, plan.cover)
	}

	img, format, err := image.Decode(io.NewSectionReader(input.reader, 0, input.size))
	if err != nil {
		return err
	}
	if normalizeRaster && format == "gif" {
		img = placeBuildGIFFrame(img, plan.size)
	}
	pageImages := []image.Image{img}
	if len(plan.pages) == 2 {
		pageImages, err = splitBuildImage(img, plan.pages[0].spread)
		if err != nil {
			return err
		}
	}

	outputFormat := format
	var assetLimit int64
	if normalizeRaster {
		outputFormat = "png"
		assetLimit = config.MaxAssetBytes()
	}
	for i, pageImage := range pageImages {
		if err := scratch.ctx.Err(); err != nil {
			return err
		}
		if normalizeRaster && pageImage.Bounds().Size() != viewport {
			pageImage = normalizeBuildRaster(pageImage, viewport)
		}
		offset := scratch.size
		var writer io.Writer = scratch
		if assetLimit > 0 {
			writer = &buildAssetWriter{scratch, assetLimit}
		}
		if err := encodeImage(writer, pageImage, outputFormat); err != nil {
			return err
		}
		size := scratch.size - offset
		reader := io.NewSectionReader(buildReader{scratch.ctx, scratch.file}, offset, size)
		if err := addBuildPage(doc, reader, size, plan.pages[i].spread, viewport, plan.cover); err != nil {
			return err
		}
	}
	if plan.cover {
		// The normalized image is linked from the cover page. The original
		// remains the cover-image asset used for thumbnails.
		_, asset, err := doc.AddAsset("image/"+format, input.reader, input.size)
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
		if viewport == (image.Point{}) {
			_, _, err := doc.SetCover(reader, size)
			return err
		}
		_, _, err := doc.SetCoverWithViewport(reader, size, viewport.X, viewport.Y)
		return err
	}
	if viewport == (image.Point{}) {
		_, _, err := doc.AddPageWithAsset(reader, size, spread)
		return err
	}
	_, _, err := doc.AddPageWithAssetViewport(reader, size, viewport.X, viewport.Y, spread)
	return err
}

func encodeImage(w io.Writer, img image.Image, format string) error {
	if format == "jpeg" {
		return jpeg.Encode(w, img, &jpeg.Options{Quality: 95})
	}
	return png.Encode(w, img)
}

func normalizeAndValidateBuildOptions(layout string, spread string) (epub.LayoutType, string, error) {
	layoutNormalized := strings.ToLower(strings.TrimSpace(layout))
	spreadNormalized := strings.ToLower(strings.TrimSpace(spread))
	if layoutNormalized == "" {
		layoutNormalized = "pre-paginated"
	}
	if spreadNormalized == "" {
		spreadNormalized = "right"
	}

	var layoutType epub.LayoutType
	switch layoutNormalized {
	case "pre-paginated":
		layoutType = epub.LayoutPrePaginated
	case "reflowable":
		layoutType = epub.LayoutReflowable
	default:
		return epub.LayoutUnknown, "", newBadRequestError(
			"invalid_layout",
			"Invalid layout.",
			fmt.Errorf("unsupported layout: %q", layout),
		)
	}

	switch spreadNormalized {
	case "right", "left", "center":
		return layoutType, spreadNormalized, nil
	default:
		return epub.LayoutUnknown, "", newBadRequestError(
			"invalid_spread",
			"Invalid spread.",
			fmt.Errorf("unsupported spread: %q", spread),
		)
	}
}

func calculatePageSpread(index int, spread string) string {
	if index == 0 {
		return "center"
	}

	switch spread {
	case "right":
		if index%2 == 1 {
			return "right"
		}
		return "left"
	case "left":
		if index%2 == 1 {
			return "left"
		}
		return "right"
	default:
		return "center"
	}
}
