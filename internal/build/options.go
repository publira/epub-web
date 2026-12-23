package build

import (
	"fmt"
	"image"
	"image/color"
	"log/slog"
	"strconv"
	"strings"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/publication"
)

// The files a build can produce. An empty format selects OutputEPUB.
const (
	OutputEPUB = "epub"
	OutputCBZ  = "cbz"
)

type Options struct {
	OutputFormat    string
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

type validatedBuildOptions struct {
	layout       epub.LayoutType
	spread       string
	viewportMode string
	viewport     image.Point
	limits       buildDimensionLimits
	quality      imageQuality
}

func validateBuildOptions(req Options, count int) (validatedBuildOptions, error) {
	if count == 0 {
		return validatedBuildOptions{}, ErrNoImages
	}
	if err := req.Metadata.Validate(); err != nil {
		return validatedBuildOptions{}, err
	}
	if err := publication.ValidateChapters(req.Chapters, count); err != nil {
		return validatedBuildOptions{}, err
	}
	if req.CoverIndex != nil && (!req.Cover || *req.CoverIndex < 0 || *req.CoverIndex >= count) {
		return validatedBuildOptions{}, ErrImageOptions
	}
	layout, spread, err := normalizeAndValidateBuildOptions(req.Layout, req.Spread)
	if err != nil {
		return validatedBuildOptions{}, err
	}
	if err := req.ValidatePageOptions(count); err != nil {
		return validatedBuildOptions{}, err
	}
	if req.OutputFormat == OutputCBZ {
		// A CBZ has no layout or viewport. The page size only applies where the
		// images themselves are resized to it.
		layout = epub.LayoutPrePaginated
		if !req.NormalizeRaster {
			req.ViewportMode = "original"
		}
	}
	mode, viewport, err := parseBuildViewport(req, layout)
	if err != nil {
		return validatedBuildOptions{}, err
	}
	limits := buildDimensionLimits{config.MaxImagePixels(), config.MaxImageLongEdge()}
	quality, err := parseImageQuality(req.ImageQualityOptions, limits)
	if err != nil {
		return validatedBuildOptions{}, err
	}
	if req.NormalizeRaster {
		if mode == "original" {
			return validatedBuildOptions{}, fmt.Errorf("%w: layout %q and viewport mode %q", ErrRasterMode, layout, req.ViewportMode)
		}
		// Keep raster allocations bounded even on deployments that disable
		// the configurable image limits.
		if limits.pixels == 0 || limits.pixels > maxBuildRasterPixels {
			limits.pixels = maxBuildRasterPixels
		}
		if mode == "manual" {
			if err := limits.validate(quality.resize(viewport), "raster canvas"); err != nil {
				return validatedBuildOptions{}, err
			}
		}
	}
	return validatedBuildOptions{layout, spread, mode, viewport, limits, quality}, nil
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

// ValidatePageOptions checks the transport-independent shape before loading inputs.
func (req Options) ValidatePageOptions(count int) error {
	switch req.OutputFormat {
	case "", OutputEPUB:
	case OutputCBZ:
		if req.Profile != "" && req.Profile != "none" {
			return fmt.Errorf("%w: profiles check EPUB files", ErrProfile)
		}
	default:
		return fmt.Errorf("%w: %q", ErrOutputFormat, req.OutputFormat)
	}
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

func validateGeneratedBuildCanvas(size image.Point, name string) error {
	pixels := config.MaxImagePixels()
	if pixels == 0 || pixels > maxBuildRasterPixels {
		pixels = maxBuildRasterPixels
	}
	return (buildDimensionLimits{pixels, config.MaxImageLongEdge()}).validate(size, name)
}
