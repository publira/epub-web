package build

import (
	"image"
	"image/color"
	"io"

	"golang.org/x/image/draw"
)

// A raster canvas needs up to eight bytes per pixel for a 16-bit PNG.
const maxBuildRasterPixels = 16 << 20

type buildAssetWriter struct {
	io.Writer
	remaining int64
}

func (w *buildAssetWriter) Write(p []byte) (int, error) {
	if int64(len(p)) > w.remaining {
		return 0, ErrAssetSize
	}
	n, err := w.Writer.Write(p)
	w.remaining -= int64(n)
	return n, err
}

func renderBuildRaster(src image.Image, canvas image.Point, fit bool, background color.Color) image.Image {
	bounds := image.Rectangle{Max: canvas}
	var dst draw.Image
	switch src.ColorModel() {
	case color.Gray16Model, color.NRGBA64Model, color.RGBA64Model:
		dst = image.NewRGBA64(bounds)
	default:
		dst = image.NewRGBA(bounds)
	}
	op := draw.Src
	if background != nil {
		draw.Draw(dst, bounds, image.NewUniform(background), image.Point{}, draw.Src)
		op = draw.Over
	}
	target := bounds
	if fit {
		target = fitBuildRaster(src.Bounds().Size(), canvas)
	}
	draw.ApproxBiLinear.Scale(dst, target, src, src.Bounds(), op, nil)
	return dst
}

func placeBuildGIFFrame(frame image.Image, size image.Point) image.Image {
	bounds := image.Rectangle{Max: size}
	if frame.Bounds() == bounds {
		return frame
	}
	// GIF decoding returns the first frame, which can occupy only part of
	// the logical screen. Retain its offset when sizing and splitting.
	screen := image.NewRGBA(bounds)
	draw.Draw(screen, frame.Bounds(), frame, frame.Bounds().Min, draw.Src)
	return screen
}

func fitBuildRaster(source, canvas image.Point) image.Rectangle {
	sw, sh := int64(source.X), int64(source.Y)
	w, h := int64(canvas.X), int64(canvas.Y)
	// Round the shorter scaled edge to the nearest pixel, keeping very
	// narrow images visible even when the canvas is only a few pixels wide.
	if sw*h > sh*w {
		h = max(1, (sh*w+sw/2)/sw)
	} else {
		w = max(1, (sw*h+sh/2)/sh)
	}
	size := image.Pt(int(w), int(h))
	origin := canvas.Sub(size).Div(2)
	return image.Rectangle{Min: origin, Max: origin.Add(size)}
}

// rotatedBuildRaster exposes the rotated coordinates without allocating another
// full raster. Its subimages share the same source, including for odd splits.
type rotatedBuildRaster struct {
	image.Image
	bounds image.Rectangle
	angle  int
}

func rotateBuildRaster(src image.Image, angle int) image.Image {
	if angle == 0 {
		return src
	}
	size := src.Bounds().Size()
	if angle%180 == 90 {
		size.X, size.Y = size.Y, size.X
	}
	return rotatedBuildRaster{src, image.Rectangle{Max: size}, angle}
}

func (r rotatedBuildRaster) Bounds() image.Rectangle {
	return r.bounds
}

func (r rotatedBuildRaster) At(x, y int) color.Color {
	if !image.Pt(x, y).In(r.bounds) {
		return color.RGBA{}
	}
	bounds := r.Image.Bounds()
	switch r.angle {
	case 90:
		return r.Image.At(bounds.Min.X+y, bounds.Max.Y-1-x)
	case 180:
		return r.Image.At(bounds.Max.X-1-x, bounds.Max.Y-1-y)
	default:
		return r.Image.At(bounds.Max.X-1-y, bounds.Min.Y+x)
	}
}

func (r rotatedBuildRaster) SubImage(bounds image.Rectangle) image.Image {
	r.bounds = r.bounds.Intersect(bounds)
	return r
}
