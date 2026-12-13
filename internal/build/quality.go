package build

import (
	"errors"
	"image"
	"math"
	"strconv"
	"strings"
)

var ErrImageQuality = errors.New("invalid image quality settings")

// ImageQualityOptions controls the raster and encoding of each output page.
type ImageQualityOptions struct {
	ImagePreset      string `json:"image_preset"`
	ImageMaxLongEdge string `json:"image_max_long_edge"`
	ImageJPEGQuality string `json:"image_jpeg_quality"`
	ImageFormat      string `json:"image_format"`
}

type imageQuality struct {
	longEdge int
	jpeg     int
	format   string
}

func parseImageQuality(opts ImageQualityOptions, limits buildDimensionLimits) (imageQuality, error) {
	maxEdge := int64(math.MaxInt32)
	if limits.longEdge > 0 {
		maxEdge = min(maxEdge, limits.longEdge)
	}
	if limits.pixels > 0 {
		maxEdge = min(maxEdge, limits.pixels)
	}
	maxEdge = min(maxEdge, maxBuildRasterPixels)

	var q imageQuality
	if opts.ImagePreset != "custom" && (opts.ImageMaxLongEdge != "" || opts.ImageJPEGQuality != "") {
		return q, ErrImageQuality
	}
	switch opts.ImagePreset {
	case "", "original":
		if opts.ImageFormat != "" && opts.ImageFormat != "auto" {
			return q, ErrImageQuality
		}
		return q, nil
	case "high":
		q.longEdge, q.jpeg = 2560, 92
	case "standard":
		q.longEdge, q.jpeg = 1920, 82
	case "lightweight":
		q.longEdge, q.jpeg = 1280, 65
	case "custom":
		edge, edgeErr := strconv.ParseUint(strings.TrimSpace(opts.ImageMaxLongEdge), 10, 31)
		quality, qualityErr := strconv.ParseUint(strings.TrimSpace(opts.ImageJPEGQuality), 10, 7)
		if edgeErr != nil || qualityErr != nil || edge == 0 || int64(edge) > maxEdge || quality < 1 || quality > 100 {
			return q, ErrImageQuality
		}
		q.longEdge, q.jpeg = int(edge), int(quality)
	default:
		return q, ErrImageQuality
	}
	q.longEdge = min(q.longEdge, int(maxEdge))
	switch opts.ImageFormat {
	case "", "auto":
	case "jpeg", "png":
		q.format = opts.ImageFormat
	default:
		return q, ErrImageQuality
	}
	return q, nil
}

func (q imageQuality) resize(size image.Point) image.Point {
	if q.longEdge == 0 || max(size.X, size.Y) <= q.longEdge {
		return size
	}
	cap := image.Pt(q.longEdge, q.longEdge)
	return fitBuildRaster(size, cap).Size()
}

// planRaster returns an empty format when the source bytes can be copied.
func (q imageQuality) planRaster(source buildImageInfo, page image.Point, split bool, canvas image.Point) (size image.Point, format string) {
	size = page
	if canvas != (image.Point{}) {
		size = canvas
	}
	size = q.resize(size)
	changed := size != page || split
	switch {
	case q.format != "":
		if changed || source.format != q.format || q.format == "jpeg" {
			format = q.format
		}
	case q.jpeg > 0 && source.format == "jpeg":
		format = "jpeg"
	case changed:
		format = "png"
		if q.jpeg == 0 && source.format == "jpeg" && canvas == (image.Point{}) {
			format = "jpeg"
		}
	}
	return size, format
}
