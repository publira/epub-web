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
// target columns of a strip and the source columns whose weights are held at
// once, which bounds the working memory for any aspect ratio.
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
	// A strip also reads the source columns that its kernel reaches on both
	// sides. Subtracting them keeps all weights of a strip in memory, except
	// when a single target column covers more than the limit.
	margin := int(2*draw.CatmullRom.Support) + 1
	width := min(target.Dx(), buildFilterColumns, max(1, int(buildFilterSourceColumns/columns.ratio)-margin))
	scaled := make([]buildFilterSum, width)
	// Unfinished target rows and their total weights, each at its index modulo
	// the length.
	pending := make([][]buildFilterSum, min(target.Dy(), rows.overlap()))
	totals := make([]float64, len(pending))
	for i := range pending {
		pending[i] = make([]buildFilterSum, width)
	}
	line := image.NewRGBA64(image.Rect(0, 0, width, 1))
	strip := newBuildFilterStrip(columns, width)

	for left := 0; left < target.Dx(); left += width {
		scaled = scaled[:min(width, target.Dx()-left)]
		strip.move(left, len(scaled))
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

// buildFilterStrip scales rows to one strip of target columns. It holds the
// horizontal weights by source column, so that each source pixel is read once.
type buildFilterStrip struct {
	axis        buildFilterAxis
	left        int       // first target column
	totals      []float64 // total weight of each target column
	source, end int       // source columns that reach the strip
	loaded      int       // first source column that weights holds
	reach       int       // weights per source column
	first       []int     // first target column each source column reaches, relative to left
	weights     []float64 // reach normalized weights per source column
}

func newBuildFilterStrip(axis buildFilterAxis, width int) *buildFilterStrip {
	held, reach := min(axis.source, buildFilterSourceColumns), min(axis.overlap(), width)
	return &buildFilterStrip{
		axis:    axis,
		totals:  make([]float64, width),
		reach:   reach,
		first:   make([]int, held),
		weights: make([]float64, held*reach),
	}
}

// move selects the target columns of the strip. Only the last strip may be
// narrower than the ones before.
func (s *buildFilterStrip) move(left, width int) {
	s.left, s.totals, s.reach = left, s.totals[:width], min(s.reach, width)
	s.source, _ = s.axis.sources(left)
	_, s.end = s.axis.sources(left + width - 1)
	for i := range s.totals {
		s.totals[i] = 0
		first, end := s.axis.sources(left + i)
		for source := first; source < end; source++ {
			s.totals[i] += s.axis.weight(source, left+i)
		}
	}
	s.load(s.source)
}

// load replaces the weights with those of the source columns from source on.
func (s *buildFilterStrip) load(source int) {
	s.loaded = source
	clear(s.weights)
	for i := range min(len(s.first), s.end-source) {
		first, end := s.axis.targets(source + i)
		base := -1
		for column := max(first-s.left, 0); column < min(end-s.left, len(s.totals)); column++ {
			weight := s.axis.weight(source+i, s.left+column)
			if weight == 0 {
				continue
			}
			if base < 0 {
				// Keep every index in the strip valid for scaleRow.
				base = min(column, len(s.totals)-s.reach)
			}
			// Rounding can leave a negligible weight past the reach.
			if slot := column - base; slot < s.reach {
				s.weights[i*s.reach+slot] = weight / s.totals[column]
			}
		}
		s.first[i] = max(base, 0)
	}
}

// scaleRow adds the source row that starts at origin to dst.
func (s *buildFilterStrip) scaleRow(dst []buildFilterSum, src image.RGBA64Image, origin image.Point) {
	for source := s.source; source < s.end; source += len(s.first) {
		if s.loaded != source {
			s.load(source)
		}
		for i, first := range s.first[:min(len(s.first), s.end-source)] {
			pixel := src.RGBA64At(origin.X+source+i, origin.Y)
			sample := buildFilterSum{float64(pixel.R), float64(pixel.G), float64(pixel.B), float64(pixel.A)}
			sums := dst[first:][:s.reach]
			for slot, weight := range s.weights[i*s.reach:][:s.reach] {
				sums[slot].add(&sample, weight)
			}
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
		return r.convertNYCbCrA(rect, src)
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

// convertNYCbCrA copies src into a raster with the bounds rect. It leaves the
// colors unassociated, so low alpha values do not reduce their precision.
func (r buildRotation) convertNYCbCrA(rect image.Rectangle, src *image.NYCbCrA) *image.NRGBA {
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
}

// pngBuildRaster converts 8-bit color models that png.Encode would write with
// 16 bits per channel. A copy takes four bytes per pixel. Other rasters stay
// as they are, so 16-bit sources keep their depth.
func pngBuildRaster(src image.Image) image.Image {
	bounds := src.Bounds()
	rect := image.Rectangle{Max: bounds.Size()}
	switch src := src.(type) {
	case *image.YCbCr, *image.CMYK:
		dst := image.NewRGBA(rect)
		draw.Draw(dst, rect, src, bounds.Min, draw.Src)
		return dst
	case *image.NYCbCrA:
		r := buildRotation{bounds.Min, image.Pt(1, 0), image.Pt(0, 1)}
		return r.convertNYCbCrA(rect, src)
	default:
		return src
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
