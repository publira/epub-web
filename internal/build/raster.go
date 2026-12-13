package build

import (
	"image"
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

func renderBuildRaster(src image.Image, canvas image.Point, fit, white bool) image.Image {
	bounds := image.Rectangle{Max: canvas}
	var dst draw.Image
	switch src.(type) {
	case *image.Gray16, *image.NRGBA64, *image.RGBA64:
		dst = image.NewRGBA64(bounds)
	default:
		dst = image.NewRGBA(bounds)
	}
	op := draw.Src
	if white {
		draw.Draw(dst, bounds, image.White, image.Point{}, draw.Src)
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
