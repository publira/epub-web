// Package build prepares and encodes EPUBs from ordered images.
package build

import (
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"math"
	"os"
	"strconv"
	"strings"

	_ "image/gif"

	"github.com/publira/epub"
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
	ErrRasterMode         = errors.New("invalid raster normalization mode")
	ErrAssetSize          = errors.New("asset size limit exceeded")
	ErrImagePixels        = errors.New("image pixel limit exceeded")
	ErrImageLongEdge      = errors.New("image long edge limit exceeded")
	ErrImageDimensions    = errors.New("failed to parse image dimensions")
	ErrAddImage           = errors.New("failed to add image")
	ErrScratchLimit       = errors.New("build scratch limit exceeded")
)

type Options struct {
	Profile         string
	Title           string
	Authors         []string
	Direction       string
	Layout          string
	Spread          string
	Language        string
	Cover           bool
	CoverIndex      *int
	Metadata        publication.Metadata
	Chapters        []publication.Chapter
	ViewportMode    string
	ViewportWidth   string
	ViewportHeight  string
	NormalizeRaster bool
	SplitPolicy     string
	ImageOptions    []ImageOptions
	BlankPages      []BlankPageOptions
	ImageQualityOptions
}

// ImageOptions overrides the book defaults for a single input.
type ImageOptions struct {
	Split      string `json:"split"`
	Placement  string `json:"placement"`
	Rotation   int    `json:"rotation"`
	Background string `json:"background"`
}

// BlankPageOptions inserts a logical page before a zero-based input index.
// The input count denotes the end of the book.
type BlankPageOptions struct {
	BeforeImage *int   `json:"before_image"`
	Placement   string `json:"placement"`
	Background  string `json:"background"`
}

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

type buildPage struct {
	dimensions image.Point
	spread     string
}

type buildImagePlan struct {
	pages      []buildPage
	imageIndex int
	cover      bool
	blank      bool
	rotation   int
	background color.Color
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
		s.file = nil
	}
}

func (s *buildScratch) Write(p []byte) (int, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	if s.limit > 0 && int64(len(p)) > s.limit-s.size {
		return 0, ErrScratchLimit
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

func buildDocument(ctx context.Context, req Options, images []Image, scratch *buildScratch) (*epub.Document, error) {
	if len(images) == 0 {
		return nil, ErrNoImages
	}
	if err := req.Metadata.Validate(); err != nil {
		return nil, err
	}
	if err := publication.ValidateChapters(req.Chapters, len(images)); err != nil {
		return nil, err
	}
	if req.CoverIndex != nil && (!req.Cover || *req.CoverIndex < 0 || *req.CoverIndex >= len(images)) {
		return nil, ErrImageOptions
	}
	layout, spread, err := normalizeAndValidateBuildOptions(req.Layout, req.Spread)
	if err != nil {
		return nil, err
	}
	if err := req.ValidatePageOptions(len(images)); err != nil {
		return nil, err
	}
	mode, viewport, err := parseBuildViewport(req, layout)
	if err != nil {
		return nil, err
	}
	limits := buildDimensionLimits{config.MaxImagePixels(), config.MaxImageLongEdge()}
	quality, err := parseImageQuality(req.ImageQualityOptions, limits)
	if err != nil {
		return nil, err
	}
	if req.NormalizeRaster {
		if mode == "original" {
			return nil, fmt.Errorf("%w: layout %q and viewport mode %q", ErrRasterMode, layout, req.ViewportMode)
		}
		// Keep raster allocations bounded even on deployments that disable
		// the configurable image limits.
		if limits.pixels == 0 || limits.pixels > maxBuildRasterPixels {
			limits.pixels = maxBuildRasterPixels
		}
		if mode == "manual" {
			if err := limits.validate(quality.resize(viewport), "raster canvas"); err != nil {
				return nil, err
			}
		}
	}
	sources, err := validateBuildImages(ctx, images, limits)
	if err != nil {
		return nil, err
	}
	plan, pageCount, err := planBuildPages(sources, spread, req)
	if err != nil {
		return nil, err
	}
	if err := ValidatePageCount(pageCount); err != nil {
		return nil, err
	}
	var blankCanvas image.Point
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
		Layout:    layout,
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
			err = addBlankBuildPage(doc, entry, blankCanvas, viewport, quality, scratch)
		} else {
			input := images[entry.imageIndex]
			input.Reader = buildReader{ctx, input.Reader}
			err = addBuildImage(doc, input, sources[entry.imageIndex], entry, viewport, req.NormalizeRaster, quality, scratch)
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

func parseBuildViewport(req Options, layout epub.LayoutType) (string, image.Point, error) {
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
		return "", image.Point{}, fmt.Errorf("%w: %q × %q", ErrViewportDimensions, req.ViewportWidth, req.ViewportHeight)
	default:
		return "", image.Point{}, fmt.Errorf("%w: %q", ErrViewportMode, req.ViewportMode)
	}
}

// ValidatePageCount checks the configured page limit before inputs are opened.
func ValidatePageCount(count int) error {
	if maxPages := config.MaxPages(); maxPages > 0 && count > maxPages {
		slog.Warn("build: too many pages", "pages", count, "maxPages", maxPages)
		return fmt.Errorf("%w: %d pages exceeds %d", ErrPageLimit, count, maxPages)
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
		return fmt.Errorf("%w: %s", ErrImagePixels, name)
	}
	if limits.longEdge > 0 && longEdge > limits.longEdge {
		slog.Warn("build: image long edge limit exceeded", "longEdge", longEdge, "maxLongEdge", limits.longEdge)
		return fmt.Errorf("%w: %s", ErrImageLongEdge, name)
	}
	return nil
}

func validateBuildImages(ctx context.Context, images []Image, limits buildDimensionLimits) ([]buildImageInfo, error) {
	maxAssetSize := config.MaxAssetBytes()
	sources := make([]buildImageInfo, len(images))
	var group errgroup.Group
	group.SetLimit(config.Workers())
	for i, input := range images {
		group.Go(func() error {
			if err := ctx.Err(); err != nil {
				return err
			}
			if maxAssetSize > 0 && input.Size > maxAssetSize {
				slog.Warn("build: asset size limit exceeded", "assetSize", input.Size, "maxAssetSize", maxAssetSize)
				return fmt.Errorf("%w: %s", ErrAssetSize, input.Name)
			}
			reader := io.NewSectionReader(buildReader{ctx, input.Reader}, 0, input.Size)
			cfg, format, err := image.DecodeConfig(reader)
			if ctx.Err() != nil {
				return ctx.Err()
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
	return sources, nil
}

// ValidatePageOptions checks the transport-independent shape before loading inputs.
func (req Options) ValidatePageOptions(count int) error {
	switch req.Profile {
	case "", "none", "ebpaj", "kadokawa", "kindle":
	default:
		return ErrProfile
	}
	if err := ValidatePageCount(count + len(req.BlankPages)); err != nil {
		return err
	}
	switch req.SplitPolicy {
	case "", "auto", "keep":
	default:
		return fmt.Errorf("%w: %q", ErrSplitPolicy, req.SplitPolicy)
	}
	if req.ImageOptions != nil && len(req.ImageOptions) != count {
		return fmt.Errorf("%w: expected %d entries, got %d", ErrImageOptions, count, len(req.ImageOptions))
	}
	for i, override := range req.ImageOptions {
		switch override.Split {
		case "", "auto", "split", "keep":
		default:
			return fmt.Errorf("%w: invalid split for image %d", ErrImageOptions, i+1)
		}
		if !validBuildPlacement(override.Placement) || !validBuildBackground(override.Background) ||
			override.Rotation < 0 || override.Rotation >= 360 || override.Rotation%90 != 0 {
			return fmt.Errorf("%w: invalid edits for image %d", ErrImageOptions, i+1)
		}
	}
	last := 0
	for i, blank := range req.BlankPages {
		if blank.BeforeImage == nil || *blank.BeforeImage < last || *blank.BeforeImage > count ||
			!validBuildPlacement(blank.Placement) || !validBuildBackground(blank.Background) {
			return fmt.Errorf("%w: invalid blank page %d", ErrImageOptions, i+1)
		}
		last = *blank.BeforeImage
	}
	return nil
}

func validBuildPlacement(placement string) bool {
	return placement == "" || placement == "auto" || placement == "left" || placement == "right" || placement == "center"
}

func validBuildBackground(background string) bool {
	return background == "" || buildBackground(background) != nil
}

func buildBackground(background string) color.Color {
	if len(background) != 7 || background[0] != '#' {
		return nil
	}
	rgb, err := strconv.ParseUint(background[1:], 16, 24)
	if err != nil {
		return nil
	}
	return color.RGBA{R: uint8(rgb >> 16), G: uint8(rgb >> 8), B: uint8(rgb), A: 255}
}

func buildPlacement(override, previous, spread, nextSplitSide string) string {
	if override != "" && override != "auto" {
		return override
	}
	placement := calculatePageSpread(previous, spread)
	if placement == nextSplitSide {
		// Give the preceding page its own spread so the split halves can pair.
		return "center"
	}
	return placement
}

func planBuildPages(sources []buildImageInfo, spread string, req Options) ([]buildImagePlan, int, error) {
	plan := make([]buildImagePlan, 0, len(sources)+len(req.BlankPages))
	pageCount := len(sources) + len(req.BlankPages)
	coverIndex := 0
	if req.CoverIndex != nil {
		coverIndex = *req.CoverIndex
	}
	blanks := req.BlankPages
	for i := 0; i <= len(sources); i++ {
		for len(blanks) > 0 && *blanks[0].BeforeImage == i {
			blank := blanks[0]
			plan = append(plan, buildImagePlan{
				blank: true, background: buildBackground(blank.Background),
				pages: []buildPage{{spread: blank.Placement}},
			})
			blanks = blanks[1:]
		}
		if i == len(sources) {
			break
		}
		var override ImageOptions
		if req.ImageOptions != nil {
			override = req.ImageOptions[i]
		}
		entry := buildImagePlan{imageIndex: i, rotation: override.Rotation, background: buildBackground(override.Background)}
		size := sources[i].size
		if entry.rotation%180 == 90 {
			size.X, size.Y = size.Y, size.X
		}
		switch {
		case req.Cover && i == coverIndex:
			entry.cover = true
			entry.pages = []buildPage{{size, "center"}}
		case shouldSplitBuildImage(size, req.SplitPolicy, override.Split):
			if size.X < 2 {
				return nil, 0, fmt.Errorf("%w: image %d needs at least two columns to split", ErrImageOptions, i+1)
			}
			leftWidth := size.X / 2
			entry.pages = []buildPage{
				{image.Pt(leftWidth, size.Y), "left"},
				{image.Pt(size.X-leftWidth, size.Y), "right"},
			}
			if req.Direction != "ltr" {
				entry.pages[0], entry.pages[1] = entry.pages[1], entry.pages[0]
			}
			pageCount++
		default:
			entry.pages = []buildPage{{size, override.Placement}}
		}
		plan = append(plan, entry)
	}
	assignBuildSpreads(plan, spread)
	return plan, pageCount, nil
}

func assignBuildSpreads(plan []buildImagePlan, spread string) {
	previous := ""
	for i, entry := range plan {
		if entry.cover {
			continue
		}
		if len(entry.pages) == 2 {
			previous = entry.pages[1].spread
			continue
		}
		nextSplitSide := ""
		if i+1 < len(plan) && len(plan[i+1].pages) == 2 {
			nextSplitSide = plan[i+1].pages[0].spread
		}
		page := &entry.pages[0]
		page.spread = buildPlacement(page.spread, previous, spread, nextSplitSide)
		previous = page.spread
	}
}

func shouldSplitBuildImage(size image.Point, policy, override string) bool {
	switch override {
	case "split":
		return true
	case "keep":
		return false
	default:
		return policy != "keep" && size.X > size.Y
	}
}

func automaticBuildViewport(plan []buildImagePlan) image.Point {
	counts := make(map[image.Point]int)
	var viewport image.Point
	for _, input := range plan {
		if input.blank {
			continue
		}
		if viewport == (image.Point{}) {
			viewport = input.pages[0].dimensions
		}
		if input.cover {
			continue
		}
		for _, page := range input.pages {
			counts[page.dimensions]++
		}
	}

	// Count first, then walk in spine order so a tie goes to the first page.
	best := 0
	for _, input := range plan {
		if input.cover || input.blank {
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

func validateGeneratedBuildCanvas(size image.Point, name string) error {
	pixels := config.MaxImagePixels()
	if pixels == 0 || pixels > maxBuildRasterPixels {
		pixels = maxBuildRasterPixels
	}
	return (buildDimensionLimits{pixels, config.MaxImageLongEdge()}).validate(size, name)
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

func addEncodedBuildPage(doc *epub.Document, img image.Image, format string, jpegQuality int, spread string, viewport image.Point, cover bool, scratch *buildScratch) error {
	offset := scratch.size
	var writer io.Writer = scratch
	if assetLimit := config.MaxAssetBytes(); assetLimit > 0 {
		writer = &buildAssetWriter{scratch, assetLimit}
	}
	if err := encodeBuildImage(writer, img, format, jpegQuality); err != nil {
		return err
	}
	size := scratch.size - offset
	reader := io.NewSectionReader(buildReader{scratch.ctx, scratch.file}, offset, size)
	return addBuildPage(doc, reader, size, spread, viewport, cover)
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
		var err error
		if viewport == (image.Point{}) {
			_, _, err = doc.SetCover(reader, size)
		} else {
			_, _, err = doc.SetCoverWithViewport(reader, size, viewport.X, viewport.Y)
		}
		if err == nil && len(doc.Pages) > 1 {
			// SetCover inserts at the front. The submitted spine order is
			// authoritative when a later image was marked as the cover.
			coverPage := doc.Pages[0]
			copy(doc.Pages, doc.Pages[1:])
			doc.Pages[len(doc.Pages)-1] = coverPage
			for i, page := range doc.Pages {
				page.Order = i
			}
		}
		return err
	}
	if viewport == (image.Point{}) {
		_, _, err := doc.AddPageWithAsset(reader, size, spread)
		return err
	}
	_, _, err := doc.AddPageWithAssetViewport(reader, size, viewport.X, viewport.Y, spread)
	return err
}

func encodeBuildImage(w io.Writer, img image.Image, format string, quality int) error {
	if format == "jpeg" {
		if quality == 0 {
			quality = 95
		}
		return jpeg.Encode(w, img, &jpeg.Options{Quality: quality})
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
		return epub.LayoutUnknown, "", fmt.Errorf("%w: %q", ErrLayout, layout)
	}

	switch spreadNormalized {
	case "right", "left", "center":
		return layoutType, spreadNormalized, nil
	default:
		return epub.LayoutUnknown, "", fmt.Errorf("%w: %q", ErrSpread, spread)
	}
}

func calculatePageSpread(previous, spread string) string {
	if previous == "" || spread == "center" {
		return "center"
	}

	switch previous {
	case "right":
		return "left"
	case "left":
		return "right"
	default:
		return spread
	}
}
