package build

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"path"
	"reflect"
	"runtime"
	"testing"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/publication"
	xdraw "golang.org/x/image/draw"
)

func TestNormalizeBuildRaster(t *testing.T) {
	// The nonzero origin matches the right half of a split spread.
	source := image.NewNRGBA(image.Rect(5, 0, 7, 1))
	source.SetNRGBA(5, 0, color.NRGBA{R: 255, A: 128})
	source.SetNRGBA(6, 0, color.NRGBA{B: 255})
	got := renderBuildRaster(source, image.Pt(2, 3), true, color.White)
	for _, tc := range []struct {
		point image.Point
		want  color.RGBA
	}{
		{image.Pt(0, 0), color.RGBA{255, 255, 255, 255}},
		{image.Pt(0, 1), color.RGBA{255, 127, 127, 255}},
		{image.Pt(1, 1), color.RGBA{255, 255, 255, 255}},
		{image.Pt(1, 2), color.RGBA{255, 255, 255, 255}},
	} {
		if pixel := got.At(tc.point.X, tc.point.Y); pixel != tc.want {
			t.Errorf("pixel %v = %v, want %v", tc.point, pixel, tc.want)
		}
	}
	if rect := fitBuildRaster(image.Pt(1, 100), image.Pt(4, 4)); rect != image.Rect(1, 0, 2, 4) {
		t.Errorf("thin image fit = %v", rect)
	}
	if rect := fitBuildRaster(image.Pt(4, 8), image.Pt(7, 4)); rect != image.Rect(2, 0, 4, 4) {
		t.Errorf("downscaled portrait fit = %v", rect)
	}
	highDepth := image.NewGray16(image.Rect(0, 0, 1, 1))
	highDepth.SetGray16(0, 0, color.Gray16{Y: 12345})
	got = renderBuildRaster(highDepth, image.Pt(3, 1), true, color.White)
	if r, _, _, _ := got.At(1, 0).RGBA(); r != 12345 {
		t.Errorf("16-bit sample = %d, want 12345", r)
	}
}

func TestBuildRasterSpine(t *testing.T) {
	canvas := image.Pt(4, 6)
	red := color.RGBA{R: 255, A: 255}
	blue := color.RGBA{B: 255, A: 255}
	cover, matching := &bytes.Buffer{}, &bytes.Buffer{}
	if err := jpeg.Encode(cover, image.NewRGBA(image.Rect(0, 0, 12, 4)), nil); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(matching, image.NewRGBA(image.Rectangle{Max: canvas}), nil); err != nil {
		t.Fatal(err)
	}
	spread := image.NewRGBA(image.Rect(0, 0, 5, 3))
	draw.Draw(spread, image.Rect(0, 0, 2, 3), image.NewUniform(red), image.Point{}, draw.Src)
	draw.Draw(spread, image.Rect(2, 0, 5, 3), image.NewUniform(blue), image.Point{}, draw.Src)
	var spreadPNG bytes.Buffer
	if err := encodeBuildImage(&spreadPNG, spread, "png", 0); err != nil {
		t.Fatal(err)
	}
	inputs := []Image{
		testImage("cover.jpg", cover.Bytes()),
		testImage("square.png", testPNGWithSize(t, 4, 4)),
		testImage("body.jpg", matching.Bytes()),
		testImage("spread.png", spreadPNG.Bytes()),
		testImage("last.jpg", matching.Bytes()),
	}
	for _, direction := range []string{"ltr", "rtl"} {
		t.Run(direction, func(t *testing.T) {
			req := Options{Title: "Raster", Language: "en", Cover: true, Direction: direction, NormalizeRaster: true}
			prepared, err := Prepare(t.Context(), req, inputs, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer prepared.Close()
			var book bytes.Buffer
			if err := prepared.WriteEPUB(&book); err != nil {
				t.Fatal(err)
			}
			decoded, err := epub.Decode(bytes.NewReader(book.Bytes()), int64(book.Len()))
			if err != nil {
				t.Fatal(err)
			}
			refs, err := decoded.ExtractReferencedImagesFromSpine()
			if err != nil {
				t.Fatal(err)
			}
			if len(refs) != 6 {
				t.Fatalf("got %d spine images, want 6", len(refs))
			}
			thumbnail := decoded.Assets["item/image/"+decoded.Metadata.CoverAssetID+".jpg"]
			if thumbnail == nil || thumbnail.ID == refs[0].Asset.ID || refs[0].Page.Type != epub.PageTypeCover {
				t.Fatal("cover page and thumbnail must refer to separate assets")
			}
			if data := readBuildAsset(t, thumbnail); !bytes.Equal(data, cover.Bytes()) {
				t.Fatal("cover thumbnail bytes changed")
			}

			firstSide, secondSide := "left", "right"
			firstColor, secondColor := red, blue
			if direction == "rtl" {
				firstSide, secondSide = secondSide, firstSide
				firstColor, secondColor = secondColor, firstColor
			}
			beforeSplit := "right"
			if direction == "rtl" {
				beforeSplit = "center"
			}
			assertPageSpreads(t, decoded, []string{"center", "center", beforeSplit, firstSide, secondSide, firstSide})
			for i, ref := range refs {
				data := readBuildAsset(t, ref.Asset)
				img, format, err := image.Decode(bytes.NewReader(data))
				if err != nil {
					t.Fatal(err)
				}
				if raster, viewport := img.Bounds().Size(), image.Pt(ref.Page.Width, ref.Page.Height); raster != canvas || viewport != canvas {
					t.Errorf("page %d raster %v and viewport %v, want %v for both", i, raster, viewport, canvas)
				}
				if i == 2 || i == 5 {
					if format != "jpeg" || ref.Asset.MimeType != "image/jpeg" || path.Ext(ref.Href) != ".jpg" || !bytes.Equal(data, matching.Bytes()) {
						t.Errorf("matching JPEG on page %d changed", i)
					}
				} else if format != "png" || ref.Asset.MimeType != "image/png" || path.Ext(ref.Href) != ".png" {
					t.Errorf("page %d was encoded as %s at %s", i, ref.Asset.MimeType, ref.Href)
				}
				switch i {
				case 0, 1:
					if pixel := img.At(0, 0); pixel != (color.RGBA{255, 255, 255, 255}) {
						t.Errorf("page %d padding = %v, want white", i, pixel)
					}
				case 3, 4:
					want := []color.RGBA{firstColor, secondColor}[i-3]
					if pixel := img.At(2, 2); pixel != want {
						t.Errorf("split page %d color = %v, want %v", i, pixel, want)
					}
				}
			}
		})
	}

	t.Run("matching cover shares the original asset", func(t *testing.T) {
		doc, err := buildTestDocument(t, Options{Cover: true, NormalizeRaster: true}, inputs[:1])
		if err != nil {
			t.Fatal(err)
		}
		refs, err := doc.ExtractReferencedImagesFromSpine()
		if err != nil {
			t.Fatal(err)
		}
		if len(refs) != 1 || doc.Metadata.CoverAssetID != refs[0].Asset.ID || len(doc.Assets) != 2 {
			t.Fatal("expected the cover page to share the original cover asset")
		}
	})
}

func TestBuildRasterKeepsLandscapeCentered(t *testing.T) {
	red := color.RGBA{R: 255, A: 255}
	source := image.NewRGBA(image.Rect(0, 0, 6, 2))
	draw.Draw(source, source.Bounds(), image.NewUniform(red), image.Point{}, draw.Src)
	var encoded bytes.Buffer
	if err := encodeBuildImage(&encoded, source, "png", 0); err != nil {
		t.Fatal(err)
	}
	doc, err := buildTestDocument(t, Options{
		NormalizeRaster: true,
		ViewportMode:    "manual", ViewportWidth: "6", ViewportHeight: "8",
		ImageOptions: []ImageOptions{{Split: "keep", Placement: "center"}},
	}, []Image{testImage("illustration.png", encoded.Bytes())})
	if err != nil {
		t.Fatal(err)
	}
	assertPageSpreads(t, doc, []string{"center"})
	refs, err := doc.ExtractReferencedImagesFromSpine()
	if err != nil {
		t.Fatal(err)
	}
	page, _, err := image.Decode(bytes.NewReader(readBuildAsset(t, refs[0].Asset)))
	if err != nil {
		t.Fatal(err)
	}
	if got := page.Bounds().Size(); got != image.Pt(6, 8) {
		t.Fatalf("page size = %v, want 6 × 8", got)
	}
	if page.At(0, 2) != (color.RGBA{255, 255, 255, 255}) ||
		page.At(0, 3) != red || page.At(5, 4) != red ||
		page.At(5, 5) != (color.RGBA{255, 255, 255, 255}) {
		t.Fatal("expected the entire landscape image to sit between white bands")
	}
}

func TestBuildRasterGIFFrame(t *testing.T) {
	frame := image.NewPaletted(image.Rect(4, 1, 5, 2), color.Palette{color.Black})
	var input bytes.Buffer
	if err := gif.EncodeAll(&input, &gif.GIF{
		Image:  []*image.Paletted{frame},
		Delay:  []int{0},
		Config: image.Config{ColorModel: frame.Palette, Width: 5, Height: 3},
	}); err != nil {
		t.Fatal(err)
	}
	doc, err := buildTestDocument(t, Options{
		NormalizeRaster: true, ViewportMode: "manual", ViewportWidth: "4", ViewportHeight: "4", Direction: "ltr",
	}, []Image{testImage("offset.gif", input.Bytes())})
	if err != nil {
		t.Fatal(err)
	}
	refs, err := doc.ExtractReferencedImagesFromSpine()
	if err != nil {
		t.Fatal(err)
	}
	if len(refs) != 2 {
		t.Fatalf("got %d images, want 2", len(refs))
	}
	for _, ref := range refs {
		cfg, format, err := image.DecodeConfig(bytes.NewReader(readBuildAsset(t, ref.Asset)))
		if err != nil || format != "png" || cfg.Width != 4 || cfg.Height != 4 {
			t.Errorf("decoded %v as %s: %v", cfg, format, err)
		}
	}
}

func TestBuildRasterLimits(t *testing.T) {
	input := testImage("tiny.png", testPNGWithSize(t, 8, 8))
	for _, tc := range []struct {
		name, variable, value, width, height string
		want                                 error
	}{
		{"canvas pixels", "EPUB_WEB_MAX_IMAGE_PIXELS", "128", "20", "20", ErrImagePixels},
		{"canvas edge", "EPUB_WEB_MAX_IMAGE_LONG_EDGE", "10", "12", "8", ErrImageLongEdge},
		{"absolute pixel cap", "EPUB_WEB_MAX_IMAGE_PIXELS", "0", "2147483647", "2147483647", ErrImagePixels},
		{"input pixels", "EPUB_WEB_MAX_IMAGE_PIXELS", "48", "6", "6", ErrImagePixels},
		{"asset bytes", "EPUB_WEB_MAX_ASSET_BYTES", fmt.Sprint(input.Size + 10), "150", "200", ErrAssetSize},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tc.variable, tc.value)
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			req := Options{NormalizeRaster: true, ViewportMode: "manual", ViewportWidth: tc.width, ViewportHeight: tc.height}
			book, err := Prepare(t.Context(), req, []Image{input}, 0)
			if book != nil {
				book.Close()
				t.Fatal("prepared a book despite exceeding a limit")
			}
			if !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			entries, err := os.ReadDir(dir)
			if err != nil || len(entries) != 0 {
				t.Fatalf("temporary files after failure: %v (%v)", entries, err)
			}
		})
	}

	t.Run("page limit after splitting", func(t *testing.T) {
		t.Setenv("EPUB_WEB_MAX_PAGES", "1")
		_, err := buildTestDocument(t, Options{NormalizeRaster: true}, []Image{
			testImage("spread.png", testPNGWithSize(t, 10, 5)),
		})
		if !errors.Is(err, ErrPageLimit) {
			t.Fatalf("expected ErrPageLimit, got %v", err)
		}
	})
}

func TestEditedBuildPages(t *testing.T) {
	red := color.RGBA{R: 255, A: 255}
	blue := color.RGBA{B: 255, A: 255}
	green := color.RGBA{G: 255, A: 255}
	portrait := image.NewRGBA(image.Rect(0, 0, 3, 5))
	draw.Draw(portrait, image.Rect(0, 0, 3, 3), image.NewUniform(red), image.Point{}, draw.Src)
	draw.Draw(portrait, image.Rect(0, 3, 3, 5), image.NewUniform(blue), image.Point{}, draw.Src)
	var spread bytes.Buffer
	if err := encodeBuildImage(&spread, portrait, "png", 0); err != nil {
		t.Fatal(err)
	}
	inputs := []Image{
		testImage("cover.png", testPNGWithSize(t, 8, 6)),
		testImage("portrait.png", spread.Bytes()),
		testImage("transparent.png", testPNGWithSize(t, 2, 3)),
	}
	for _, tc := range []struct {
		name, direction, mode string
		normalize             bool
		first, second         color.RGBA
	}{
		{"LTR viewport", "ltr", "auto", false, blue, red},
		{"RTL raster", "rtl", "manual", true, red, blue},
		{"RTL original", "rtl", "original", false, red, blue},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opts := Options{
				Cover: true, Direction: tc.direction, Spread: "left",
				Chapters:     []publication.Chapter{{Title: "Spread", ImageIndex: new(1)}},
				ViewportMode: tc.mode, ViewportWidth: "4", ViewportHeight: "6", NormalizeRaster: tc.normalize,
				BlankPages: []BlankPageOptions{
					{BeforeImage: new(0), Background: "#00ff00"},
					{BeforeImage: new(2)},
				},
				ImageOptions: []ImageOptions{
					{Rotation: 90, Split: "split"},
					{Rotation: 90},
					{Background: "#00ff00"},
				},
			}
			book, err := Prepare(t.Context(), opts, inputs, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer book.Close()
			var encoded bytes.Buffer
			if err := book.WriteEPUB(&encoded); err != nil {
				t.Fatal(err)
			}
			doc, err := epub.Decode(bytes.NewReader(encoded.Bytes()), int64(encoded.Len()))
			if err != nil {
				t.Fatal(err)
			}
			pages, err := doc.ExtractReferencedImagesFromSpine()
			if err != nil {
				t.Fatal(err)
			}
			if len(pages) != 6 {
				t.Fatalf("got %d pages, want 6", len(pages))
			}
			if len(doc.TOC) != 1 || doc.TOC[0].Page != pages[2].Page {
				t.Fatalf("chapter should open the first rotated half after the leading blank: %+v", doc.TOC)
			}
			if cover := pages[1]; cover.Page.Type != epub.PageTypeCover || cover.Asset.ID != doc.Metadata.CoverAssetID {
				t.Fatalf("edited cover did not retain its selected position and asset: %v", cover.Page)
			}
			firstSide, secondSide := "left", "right"
			if tc.direction == "rtl" {
				firstSide, secondSide = secondSide, firstSide
			}
			assertPageSpreads(t, doc, []string{"center", "center", firstSide, secondSide, firstSide, secondSide})
			common := image.Pt(2, 3)
			if tc.normalize {
				common = image.Pt(4, 6)
			}
			pixels := map[int]color.RGBA64{
				0: color.RGBA64Model.Convert(green).(color.RGBA64),
				2: color.RGBA64Model.Convert(tc.first).(color.RGBA64),
				3: color.RGBA64Model.Convert(tc.second).(color.RGBA64),
				4: color.RGBA64Model.Convert(color.White).(color.RGBA64),
			}
			for i, ref := range pages {
				if tc.mode != "original" && image.Pt(ref.Page.Width, ref.Page.Height) != common {
					t.Errorf("page %d viewport = %dx%d, want %v", i, ref.Page.Width, ref.Page.Height, common)
				}
				file, err := ref.Asset.Open()
				if err != nil {
					t.Fatal(err)
				}
				img, _, err := image.Decode(file)
				_ = file.Close()
				if err != nil {
					t.Fatal(err)
				}
				size := img.Bounds().Size()
				if (i == 0 || i == 4 || i == 5 || tc.normalize) && size != common {
					t.Errorf("page %d raster = %v, want %v", i, size, common)
				}
				if tc.mode == "original" && i == 1 && size != image.Pt(6, 8) {
					t.Errorf("rotated cover raster = %v, want (6,8)", size)
				}
				if want, ok := pixels[i]; ok {
					x, y := size.X/2, size.Y/2
					if got := color.RGBA64Model.Convert(img.At(x, y)); got != want {
						t.Errorf("page %d center pixel = %v, want %v", i, got, want)
					}
				}
			}
		})
	}
}

func TestBuildPaddingColorAcrossModes(t *testing.T) {
	transparent := image.NewNRGBA(image.Rect(0, 0, 4, 2))
	transparent.SetNRGBA(1, 1, color.NRGBA{R: 255, A: 255})
	var source bytes.Buffer
	if err := encodeBuildImage(&source, transparent, "png", 0); err != nil {
		t.Fatal(err)
	}
	for _, normalize := range []bool{false, true} {
		t.Run(fmt.Sprintf("normalize=%t", normalize), func(t *testing.T) {
			opts := Options{
				ViewportMode: "manual", ViewportWidth: "4", ViewportHeight: "6",
				NormalizeRaster: normalize,
				ImageOptions:    []ImageOptions{{Split: "keep", Background: "#112233"}},
			}
			book, err := Prepare(t.Context(), opts, []Image{testImage("page.png", source.Bytes())}, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer book.Close()
			pages, err := book.doc.ExtractReferencedImagesFromSpine()
			if err != nil {
				t.Fatal(err)
			}
			reader, err := pages[0].Asset.Open()
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = reader.Close() }()
			img, _, err := image.Decode(reader)
			if err != nil {
				t.Fatal(err)
			}
			if size := img.Bounds().Size(); size != image.Pt(4, 6) {
				t.Errorf("raster = %v, want (4,6)", size)
			}
			for _, pt := range []image.Point{{X: 0, Y: 0}, {X: 0, Y: 3}} {
				if got := color.RGBAModel.Convert(img.At(pt.X, pt.Y)); got != (color.RGBA{R: 17, G: 34, B: 51, A: 255}) {
					t.Errorf("padding or compositing at %v = %v", pt, got)
				}
			}
			if got := color.RGBAModel.Convert(img.At(1, 3)); got != (color.RGBA{R: 255, A: 255}) {
				t.Errorf("opaque ink = %v, want red", got)
			}
		})
	}
}

// testScreentone returns a 45° halftone of black dots on white, whose dots
// repeat about every three pixels.
func testScreentone(size image.Point) *image.Gray {
	const pitch = 3.2
	img := image.NewGray(image.Rectangle{Max: size})
	for y := range size.Y {
		for x := range size.X {
			u, v := float64(x+y)/math.Sqrt2, float64(x-y)/math.Sqrt2
			if math.Cos(2*math.Pi*u/pitch)+math.Cos(2*math.Pi*v/pitch) < 0 {
				img.Pix[y*img.Stride+x] = 0xff
			}
		}
	}
	return img
}

// testNoise returns every pixel format the decoders produce, with bounds that
// do not start at zero.
func testNoise(size image.Point) []image.Image {
	rect := image.Rectangle{Max: size}.Add(image.Pt(3, 5))
	fill := func(planes ...[]byte) {
		state := uint32(1)
		for _, plane := range planes {
			for i := range plane {
				state = state*1664525 + 1013904223
				plane[i] = byte(state >> 24)
			}
		}
	}
	gray, gray16, cmyk := image.NewGray(rect), image.NewGray16(rect), image.NewCMYK(rect)
	nrgba, nrgba64 := image.NewNRGBA(rect), image.NewNRGBA64(rect)
	paletted := image.NewPaletted(rect, make(color.Palette, 256))
	for i := range paletted.Palette {
		paletted.Palette[i] = color.NRGBA{uint8(i), uint8(255 - i), uint8(i * 7), uint8(i | 1)}
	}
	ycbcr := image.NewYCbCr(rect, image.YCbCrSubsampleRatio420)
	nycbcra := image.NewNYCbCrA(rect, image.YCbCrSubsampleRatio420)
	fill(gray.Pix, gray16.Pix, cmyk.Pix, nrgba.Pix, nrgba64.Pix, paletted.Pix)
	fill(ycbcr.Y, ycbcr.Cb, ycbcr.Cr, nycbcra.Y, nycbcra.Cb, nycbcra.Cr, nycbcra.A)
	rgba, rgba64 := image.NewRGBA(rect), image.NewRGBA64(rect)
	draw.Draw(rgba, rect, nrgba, rect.Min, draw.Src)
	draw.Draw(rgba64, rect, nrgba64, rect.Min, draw.Src)
	return []image.Image{gray, gray16, cmyk, nrgba, nrgba64, paletted, ycbcr, nycbcra, rgba, rgba64}
}

func TestBuildRasterScreentone(t *testing.T) {
	src := testScreentone(image.Pt(1200, 900))
	target := image.Rect(0, 0, 400, 300)
	// Moiré is a variation in tone that the flat halftone does not have.
	deviation := func(img image.Image) float64 {
		var sum, squares, count float64
		for y := 4; y < target.Dy()-4; y++ {
			for x := 4; x < target.Dx()-4; x++ {
				tone := float64(color.GrayModel.Convert(img.At(x, y)).(color.Gray).Y)
				sum, squares, count = sum+tone, squares+tone*tone, count+1
			}
		}
		return math.Sqrt(squares/count - (sum/count)*(sum/count))
	}
	unfiltered := image.NewRGBA(target)
	xdraw.ApproxBiLinear.Scale(unfiltered, target, src, src.Bounds(), draw.Src, nil)
	if got := deviation(unfiltered); got < 20 {
		t.Fatalf("the pattern shows no moiré without a filter: deviation %.1f", got)
	}
	for _, angle := range []int{0, 180} {
		if got := deviation(renderBuildRaster(rotateBuildRaster(src, angle), target.Max, false, nil)); got > 10 {
			t.Errorf("rotation %d: tone deviates by %.1f, want at most 10", angle, got)
		}
	}
}

func TestFilterBuildRasterMatchesKernel(t *testing.T) {
	compare := func(t *testing.T, src image.Image, canvas image.Point, fit bool, background color.Color) {
		t.Helper()
		got := renderBuildRaster(src, canvas, fit, background)
		bounds := image.Rectangle{Max: canvas}
		target, op := bounds, draw.Src
		if fit {
			target = fitBuildRaster(src.Bounds().Size(), canvas)
		}
		want := image.NewRGBA64(bounds)
		if background != nil {
			draw.Draw(want, bounds, image.NewUniform(background), image.Point{}, draw.Src)
			op = draw.Over
		}
		xdraw.CatmullRom.Scale(want, target, src, src.Bounds(), op, nil)
		for y := range canvas.Y {
			for x := range canvas.X {
				g, w := color.RGBA64Model.Convert(got.At(x, y)).(color.RGBA64), want.RGBA64At(x, y)
				for _, pair := range [][2]uint16{{g.R, w.R}, {g.G, w.G}, {g.B, w.B}, {g.A, w.A}} {
					if diff := int(pair[0]) - int(pair[1]); diff < -0x101 || diff > 0x101 {
						t.Fatalf("pixel (%d,%d) = %v, want %v", x, y, g, w)
					}
				}
			}
		}
	}
	for _, src := range testNoise(image.Pt(61, 47)) {
		t.Run(fmt.Sprintf("%T", src), func(t *testing.T) {
			compare(t, src, image.Pt(20, 16), false, nil)
			compare(t, src, image.Pt(30, 30), true, color.White)
		})
	}
	// Wider than the columns filtered at once, and down to a single pixel.
	wide := testNoise(image.Pt(4000, 5))[3]
	compare(t, wide, image.Pt(2100, 3), false, nil)
	compare(t, wide, image.Pt(1, 1), false, nil)
	// Target columns that each cover more source columns than are held.
	wide = testNoise(image.Pt(100000, 3))[3]
	compare(t, wide, image.Pt(1, 1), false, nil)
	compare(t, wide, image.Pt(5, 1), false, nil)
}

func TestFilterBuildRasterMemory(t *testing.T) {
	for _, tc := range []struct{ size, canvas image.Point }{
		{image.Pt(2000, 2000), image.Pt(1000, 1000)},
		{image.Pt(40000, 100), image.Pt(20000, 50)},
		{image.Pt(100, 40000), image.Pt(50, 20000)},
		{image.Pt(4000000, 1), image.Pt(1, 1)},
	} {
		src, canvas := image.NewGray(image.Rectangle{Max: tc.size}), tc.canvas
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		renderBuildRaster(src, canvas, false, nil)
		runtime.ReadMemStats(&after)
		raster := uint64(4 * canvas.X * canvas.Y)
		if got := after.TotalAlloc - before.TotalAlloc; got > raster+1<<20 {
			t.Errorf("%v: allocated %d bytes for a raster of %d", tc.size, got, raster)
		}
	}
}

func TestRotateBuildRaster(t *testing.T) {
	for _, src := range testNoise(image.Pt(7, 4)) {
		for _, angle := range []int{90, 180, 270} {
			t.Run(fmt.Sprintf("%T/%d", src, angle), func(t *testing.T) {
				got := rotateBuildRaster(src, angle)
				var want image.Image
				switch src.(type) {
				case *image.YCbCr:
					want = &image.RGBA{}
				case *image.NYCbCrA:
					want = &image.NRGBA{}
				default:
					want = src
				}
				if reflect.TypeOf(got) != reflect.TypeOf(want) {
					t.Fatalf("rotated into %T, want %T", got, want)
				}
				size := image.Pt(7, 4)
				if angle != 180 {
					size = image.Pt(4, 7)
				}
				if got.Bounds() != (image.Rectangle{Max: size}) {
					t.Fatalf("bounds = %v, want size %v", got.Bounds(), size)
				}
				origin := src.Bounds().Min
				for y := range 4 {
					for x := range 7 {
						at := map[int]image.Point{90: {3 - y, x}, 180: {6 - x, 3 - y}, 270: {y, 6 - x}}[angle]
						want := got.ColorModel().Convert(src.At(origin.X+x, origin.Y+y))
						if ycbcr, ok := src.(*image.NYCbCrA); ok {
							c := ycbcr.NYCbCrAAt(origin.X+x, origin.Y+y)
							r, g, b := color.YCbCrToRGB(c.Y, c.Cb, c.Cr)
							want = color.NRGBA{r, g, b, c.A}
						}
						if pixel := got.At(at.X, at.Y); pixel != want {
							t.Fatalf("source pixel (%d,%d) = %v, want %v", x, y, pixel, want)
						}
					}
				}
			})
		}
	}
}

func TestEncodeBuildImagePNGDepth(t *testing.T) {
	for _, src := range testNoise(image.Pt(7, 4)) {
		t.Run(fmt.Sprintf("%T", src), func(t *testing.T) {
			// The right half of a split spread starts inside the planes.
			pages, err := splitBuildImage(src, "right")
			if err != nil {
				t.Fatal(err)
			}
			page := pages[0]
			var encoded bytes.Buffer
			if err := encodeBuildImage(&encoded, page, "png", 0); err != nil {
				t.Fatal(err)
			}
			got, err := png.Decode(&encoded)
			if err != nil {
				t.Fatal(err)
			}
			deep := isDeepRaster(src)
			if isDeepRaster(got) != deep {
				t.Fatalf("decoded into %T, want 16-bit samples: %t", got, deep)
			}
			if got.Bounds().Size() != page.Bounds().Size() {
				t.Fatalf("size = %v, want %v", got.Bounds().Size(), page.Bounds().Size())
			}
			origin := page.Bounds().Min
			for y := range got.Bounds().Dy() {
				for x := range got.Bounds().Dx() {
					source := page.At(origin.X+x, origin.Y+y)
					want := got.ColorModel().Convert(source)
					if c, ok := source.(color.NYCbCrA); ok {
						r, g, b := color.YCbCrToRGB(c.Y, c.Cb, c.Cr)
						want = color.NRGBA{r, g, b, c.A}
					}
					if pixel := got.At(x, y); pixel != want {
						t.Fatalf("pixel (%d,%d) = %v, want %v", x, y, pixel, want)
					}
				}
			}
		})
	}
}

func TestBuildSplitPNGDepth(t *testing.T) {
	// Lossy 6x2 WebP spreads with a red left half and a blue right half. The
	// second one has an alpha value of 128 throughout.
	webp := func(encoded string) []byte {
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	opaque := webp("UklGRk4AAABXRUJQVlA4IEIAAAAwAwCdASoGAAIAAUAmJagCdLoBQAPsArgD9AMsABZtZdRAAP70o4GmF/47df7f+tD9UZ8B/noeZrTOfXTCxzdAAAA=")
	translucent := webp("UklGRnIAAABXRUJQVlA4WAoAAAAQAAAABQAAAQAAQUxQSAoAAAABB1DAiAhERP8DVlA4IEIAAAAwAwCdASoGAAIAAUAmJagCdLoBQAPsArgD9AMsABZtZdRAAP70o4GmF/47df7f+tD9UZ8B/noeZrTOfXTCxzdAAAA=")
	deepSpread := image.NewNRGBA64(image.Rect(0, 0, 6, 2))
	draw.Draw(deepSpread, image.Rect(0, 0, 3, 2), image.NewUniform(color.RGBA64{R: 0xc123, A: 0xffff}), image.Point{}, draw.Src)
	draw.Draw(deepSpread, image.Rect(3, 0, 6, 2), image.NewUniform(color.RGBA64{B: 0xc123, A: 0xffff}), image.Point{}, draw.Src)
	var deepPNG bytes.Buffer
	if err := png.Encode(&deepPNG, deepSpread); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name  string
		input Image
		alpha uint32
		deep  bool
	}{
		{"WebP", testImage("spread.webp", opaque), 0xffff, false},
		{"WebP with alpha", testImage("spread.webp", translucent), 0x8080, false},
		{"16-bit PNG", testImage("spread.png", deepPNG.Bytes()), 0xffff, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			doc, err := buildTestDocument(t, Options{Direction: "ltr"}, []Image{tc.input})
			if err != nil {
				t.Fatal(err)
			}
			assertPageSpreads(t, doc, []string{"left", "right"})
			for i, ref := range qualitySpineImages(t, doc) {
				page, err := png.Decode(bytes.NewReader(readBuildAsset(t, ref.Asset)))
				if err != nil {
					t.Fatal(err)
				}
				if isDeepRaster(page) != tc.deep {
					t.Errorf("page %d decoded into %T, want 16-bit samples: %t", i, page, tc.deep)
				}
				if size := page.Bounds().Size(); size != image.Pt(3, 2) {
					t.Errorf("page %d size = %v, want 3x2", i, size)
				}
				r, _, b, alpha := page.At(1, 1).RGBA()
				if alpha != tc.alpha || (i == 0) != (r > b) {
					t.Errorf("page %d has red %x, blue %x, and alpha %x", i, r, b, alpha)
				}
			}
		})
	}
}

func isDeepRaster(img image.Image) bool {
	switch img.(type) {
	case *image.Gray16, *image.NRGBA64, *image.RGBA64:
		return true
	default:
		return false
	}
}

func BenchmarkBuildRaster(b *testing.B) {
	// A 4,000,000-pixel JPEG page, the default input limit, reduced threefold.
	src := image.NewYCbCr(image.Rect(0, 0, 1632, 2448), image.YCbCrSubsampleRatio420)
	tone := testScreentone(src.Rect.Max)
	for y := range src.Rect.Max.Y {
		copy(src.Y[y*src.YStride:], tone.Pix[y*tone.Stride:(y+1)*tone.Stride])
	}
	for i := range src.Cb {
		src.Cb[i], src.Cr[i] = 128, 128
	}
	for _, angle := range []int{0, 90, 180} {
		b.Run(fmt.Sprintf("rotation=%d", angle), func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				page := rotateBuildRaster(src, angle)
				renderBuildRaster(page, page.Bounds().Size().Div(3), false, nil)
			}
		})
	}
}
