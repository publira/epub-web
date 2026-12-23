package build

import (
	"image"
	"image/color"
	"io"
	"math"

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
	size := src.Bounds().Size()
	// ApproxBiLinear blends four source pixels however far it reduces, so it
	// skips pixels beyond this ratio and turns screentone into moiré.
	reduced := 2*size.X > 3*target.Dx() || 2*size.Y > 3*target.Dy()
	if source, ok := src.(image.RGBA64Image); ok && reduced {
		filterBuildRaster(dst, target, source, op)
	} else {
		draw.ApproxBiLinear.Scale(dst, target, src, src.Bounds(), op, nil)
	}
	return dst
}

// filterBuildRaster works on vertical strips of the target. These limit the
// target columns of a strip and the source columns it covers, which bounds the
// working memory for any aspect ratio.
const (
	buildFilterColumns       = 1024
	buildFilterSourceColumns = 16384
)

// filterBuildRaster scales src with the draw.CatmullRom kernel. Kernel.Scale
// itself would hold 32 bytes for every target column of every source row,
// which is more than the source raster. This function adds each source row to
// the few target rows it reaches, and draws a target row once it is complete.
func filterBuildRaster(dst draw.Image, target image.Rectangle, src image.RGBA64Image, op draw.Op) {
	bounds := src.Bounds()
	columns := newBuildFilterAxis(bounds.Dx(), target.Dx())
	rows := newBuildFilterAxis(bounds.Dy(), target.Dy())
	width := min(target.Dx(), buildFilterColumns, max(1, int(buildFilterSourceColumns/columns.ratio)))
	scaled := make([]buildFilterSum, width)
	// Unfinished target rows and their total weights, each at its index modulo
	// the length.
	pending := make([][]buildFilterSum, min(target.Dy(), rows.overlap()))
	totals := make([]float64, len(pending))
	for i := range pending {
		pending[i] = make([]buildFilterSum, width)
	}
	line := image.NewRGBA64(image.Rect(0, 0, width, 1))
	var strip buildFilterStrip

	for left := 0; left < target.Dx(); left += width {
		scaled = scaled[:min(width, target.Dx()-left)]
		strip.reset(columns, left, left+len(scaled))
		finished := 0
		for y := range bounds.Dy() {
			clear(scaled)
			strip.scaleRow(scaled, src, bounds.Min.Add(image.Pt(0, y)))
			first, end := rows.targets(y)
			for row := first; row < end; row++ {
				weight := rows.weight(y, row)
				totals[row%len(pending)] += weight
				sums := pending[row%len(pending)][:len(scaled)]
				for i := range scaled {
					sums[i].add(&scaled[i], weight)
				}
			}
			for ; finished < target.Dy(); finished++ {
				if _, end := rows.sources(finished); end > y+1 {
					break
				}
				slot := finished % len(pending)
				for i := range scaled {
					line.SetRGBA64(i, 0, pending[slot][i].color(totals[slot]))
				}
				clear(pending[slot])
				totals[slot] = 0
				origin := target.Min.Add(image.Pt(left, finished))
				draw.Draw(dst, image.Rectangle{Min: origin, Max: origin.Add(image.Pt(len(scaled), 1))}, line, image.Point{}, op)
			}
		}
	}
}

// buildFilterStrip holds the horizontal weights of one strip by source column,
// so that each source pixel is read once.
type buildFilterStrip struct {
	source  int       // first source column
	reach   int       // weights per source column
	first   []int32   // first target column each source column reaches, from the left of the strip
	weights []float32 // normalized, reach per source column
}

func (s *buildFilterStrip) reset(axis buildFilterAxis, left, right int) {
	first, _ := axis.sources(left)
	_, end := axis.sources(right - 1)
	s.source, s.reach = first, min(axis.overlap(), right-left)
	if n := end - first; n > cap(s.first) {
		s.first = make([]int32, n)
		s.weights = make([]float32, n*s.reach)
	}
	s.first = s.first[:end-first]
	s.weights = s.weights[:len(s.first)*s.reach]
	clear(s.weights)
	for i := range s.first {
		s.first[i] = -1
	}
	for column := left; column < right; column++ {
		first, end := axis.sources(column)
		var total float64
		for source := first; source < end; source++ {
			total += axis.weight(source, column)
		}
		for source := first; source < end; source++ {
			i := source - s.source
			if s.first[i] < 0 {
				// Keep every index in the strip valid for scaleRow.
				s.first[i] = int32(min(column-left, right-left-s.reach))
			}
			// Rounding can leave a negligible weight past the reach.
			if slot := column - left - int(s.first[i]); slot < s.reach {
				s.weights[i*s.reach+slot] = float32(axis.weight(source, column) / total)
			}
		}
	}
}

// scaleRow adds the source row that starts at origin to dst.
func (s *buildFilterStrip) scaleRow(dst []buildFilterSum, src image.RGBA64Image, origin image.Point) {
	for i, first := range s.first {
		pixel := src.RGBA64At(origin.X+s.source+i, origin.Y)
		sample := buildFilterSum{float64(pixel.R), float64(pixel.G), float64(pixel.B), float64(pixel.A)}
		sums := dst[first:][:s.reach]
		for slot, weight := range s.weights[i*s.reach:][:s.reach] {
			sums[slot].add(&sample, float64(weight))
		}
	}
}

// buildFilterSum holds weighted sums of red, green, blue, and alpha.
type buildFilterSum [4]float64

func (s *buildFilterSum) add(sample *buildFilterSum, weight float64) {
	s[0] += sample[0] * weight
	s[1] += sample[1] * weight
	s[2] += sample[2] * weight
	s[3] += sample[3] * weight
}

func (s *buildFilterSum) color(total float64) color.RGBA64 {
	// The kernel has negative lobes, so a sum can overshoot. Premultiplied
	// colors cannot exceed their alpha.
	alpha := min(max(s[3]/total, 0), 0xffff)
	channel := func(sum float64) uint16 {
		return uint16(min(max(sum/total, 0), alpha) + 0.5)
	}
	return color.RGBA64{R: channel(s[0]), G: channel(s[1]), B: channel(s[2]), A: uint16(alpha + 0.5)}
}

// buildFilterAxis relates source pixels to target pixels along one axis.
type buildFilterAxis struct {
	source, target int
	ratio          float64 // source pixels per target pixel
	stretch        float64 // source pixels per unit of the kernel
}

func newBuildFilterAxis(source, target int) buildFilterAxis {
	ratio := float64(source) / float64(target)
	return buildFilterAxis{source, target, ratio, max(ratio, 1)}
}

// overlap returns how many target pixels one source pixel can reach.
func (a buildFilterAxis) overlap() int {
	return int(math.Ceil(2 * draw.CatmullRom.Support * a.stretch / a.ratio))
}

func (a buildFilterAxis) center(target int) float64 {
	return (float64(target)+0.5)*a.ratio - 0.5
}

func (a buildFilterAxis) weight(source, target int) float64 {
	distance := math.Abs(a.center(target)-float64(source)) / a.stretch
	if distance >= draw.CatmullRom.Support {
		return 0
	}
	return draw.CatmullRom.At(distance)
}

// sources returns the half-open range of source pixels that reach target.
func (a buildFilterAxis) sources(target int) (first, end int) {
	center, reach := a.center(target), draw.CatmullRom.Support*a.stretch
	return max(int(math.Floor(center-reach)), 0), min(int(math.Ceil(center+reach)), a.source)
}

// targets returns the half-open range of target pixels that source reaches.
func (a buildFilterAxis) targets(source int) (first, end int) {
	center, reach := (float64(source)+0.5)/a.ratio-0.5, draw.CatmullRom.Support*a.stretch/a.ratio
	return max(int(math.Floor(center-reach)), 0), min(int(math.Ceil(center+reach)), a.target)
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

// buildRotation maps the pixels of a rotated raster to its source: the pixel
// for (0, 0), and the steps for the next pixel to the right and below.
type buildRotation struct {
	origin, right, down image.Point
}

// rotateBuildRaster copies src into a raster that has the same bounds size, or
// the transposed one, so the source pixel limit covers the copy as well. It
// takes at most eight bytes per pixel. Pixel formats stay as they are, except
// that subsampled YCbCr becomes RGB.
func rotateBuildRaster(src image.Image, angle int) image.Image {
	if angle == 0 {
		return src
	}
	bounds := src.Bounds()
	rect := image.Rectangle{Max: bounds.Size()}
	var r buildRotation
	switch angle {
	case 90:
		r = buildRotation{image.Pt(bounds.Min.X, bounds.Max.Y-1), image.Pt(0, -1), image.Pt(1, 0)}
	case 180:
		r = buildRotation{bounds.Max.Sub(image.Pt(1, 1)), image.Pt(-1, 0), image.Pt(0, -1)}
	default:
		r = buildRotation{image.Pt(bounds.Max.X-1, bounds.Min.Y), image.Pt(0, 1), image.Pt(-1, 0)}
	}
	if angle%180 == 90 {
		rect.Max.X, rect.Max.Y = rect.Max.Y, rect.Max.X
	}

	switch src := src.(type) {
	case *image.Gray:
		dst := image.NewGray(rect)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 1)
		return dst
	case *image.Paletted:
		dst := image.NewPaletted(rect, src.Palette)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 1)
		return dst
	case *image.Gray16:
		dst := image.NewGray16(rect)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 2)
		return dst
	case *image.RGBA:
		dst := image.NewRGBA(rect)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 4)
		return dst
	case *image.NRGBA:
		dst := image.NewNRGBA(rect)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 4)
		return dst
	case *image.CMYK:
		dst := image.NewCMYK(rect)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 4)
		return dst
	case *image.NRGBA64:
		dst := image.NewNRGBA64(rect)
		r.copyPixels(dst.Pix, dst.Stride, src.Pix, src.Stride, src.PixOffset(r.origin.X, r.origin.Y), 8)
		return dst
	case *image.YCbCr:
		dst := image.NewRGBA(rect)
		for y := range rect.Max.Y {
			from := r.origin.Add(r.down.Mul(y))
			for x := range rect.Max.X {
				c := src.YCbCrAt(from.X, from.Y)
				red, green, blue := color.YCbCrToRGB(c.Y, c.Cb, c.Cr)
				dst.SetRGBA(x, y, color.RGBA{red, green, blue, 0xff})
				from = from.Add(r.right)
			}
		}
		return dst
	case *image.NYCbCrA:
		dst := image.NewNRGBA(rect)
		for y := range rect.Max.Y {
			from := r.origin.Add(r.down.Mul(y))
			for x := range rect.Max.X {
				c := src.NYCbCrAAt(from.X, from.Y)
				red, green, blue := color.YCbCrToRGB(c.Y, c.Cb, c.Cr)
				dst.SetNRGBA(x, y, color.NRGBA{red, green, blue, c.A})
				from = from.Add(r.right)
			}
		}
		return dst
	default:
		// RGBA64 keeps the precision of any other format.
		dst := image.NewRGBA64(rect)
		for y := range rect.Max.Y {
			from := r.origin.Add(r.down.Mul(y))
			for x := range rect.Max.X {
				dst.Set(x, y, src.At(from.X, from.Y))
				from = from.Add(r.right)
			}
		}
		return dst
	}
}

// copyPixels fills dst with pixels of size bytes, reading src from offset on.
func (r buildRotation) copyPixels(dst []byte, dstStride int, src []byte, srcStride, offset, size int) {
	right := r.right.Y*srcStride + r.right.X*size
	down := r.down.Y*srcStride + r.down.X*size
	for y := range len(dst) / dstStride {
		from := offset + y*down
		row := dst[y*dstStride : (y+1)*dstStride]
		for x := 0; x < len(row); x += size {
			copy(row[x:x+size], src[from:from+size])
			from += right
		}
	}
}
