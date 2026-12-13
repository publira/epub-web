package api

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"testing"

	"github.com/publira/epub"
)

func TestNormalizeBuildRaster(t *testing.T) {
	// The nonzero origin matches the right half of a split spread.
	source := image.NewNRGBA(image.Rect(5, 0, 7, 1))
	source.SetNRGBA(5, 0, color.NRGBA{R: 255, A: 128})
	source.SetNRGBA(6, 0, color.NRGBA{B: 255})
	got := normalizeBuildRaster(source, image.Pt(2, 3))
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
	got = normalizeBuildRaster(highDepth, image.Pt(3, 1))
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
	if err := encodeImage(&spreadPNG, spread, "png"); err != nil {
		t.Fatal(err)
	}
	inputs := []buildImage{
		rasterTestInput("cover.jpg", cover.Bytes()),
		rasterTestInput("square.png", testPNGWithSize(t, 4, 4)),
		rasterTestInput("body.jpg", matching.Bytes()),
		rasterTestInput("spread.png", spreadPNG.Bytes()),
		rasterTestInput("last.jpg", matching.Bytes()),
	}
	for _, direction := range []string{"ltr", "rtl"} {
		t.Run(direction, func(t *testing.T) {
			req := BuildRequest{Title: "Raster", Language: "en", Cover: true, Direction: direction, NormalizeRaster: true}
			doc, err := buildTestDocument(t, req, inputs)
			if err != nil {
				t.Fatal(err)
			}
			var book bytes.Buffer
			if err := epub.Encode(&book, doc); err != nil {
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
			assertPageSpreads(t, decoded, []string{"center", "center", "right", firstSide, secondSide, "left"})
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
		doc, err := buildTestDocument(t, BuildRequest{Cover: true, NormalizeRaster: true}, inputs[:1])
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
	doc, err := buildTestDocument(t, BuildRequest{
		NormalizeRaster: true, ViewportMode: "manual", ViewportWidth: "4", ViewportHeight: "4", Direction: "ltr",
	}, []buildImage{rasterTestInput("offset.gif", input.Bytes())})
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
	input := rasterTestInput("tiny.png", testPNGWithSize(t, 8, 8))
	for _, tc := range []struct {
		name, variable, value, width, height, code string
	}{
		{"canvas pixels", "EPUB_WEB_MAX_IMAGE_PIXELS", "128", "20", "20", "image_pixels_limit_exceeded"},
		{"canvas edge", "EPUB_WEB_MAX_IMAGE_LONG_EDGE", "10", "12", "8", "image_long_edge_limit_exceeded"},
		{"absolute pixel cap", "EPUB_WEB_MAX_IMAGE_PIXELS", "0", "2147483647", "2147483647", "image_pixels_limit_exceeded"},
		{"input pixels", "EPUB_WEB_MAX_IMAGE_PIXELS", "48", "6", "6", "image_pixels_limit_exceeded"},
		{"asset bytes", "EPUB_WEB_MAX_ASSET_BYTES", fmt.Sprint(input.size + 10), "150", "200", "asset_size_limit_exceeded"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(tc.variable, tc.value)
			dir := t.TempDir()
			t.Setenv("TMPDIR", dir)
			req := BuildRequest{NormalizeRaster: true, ViewportMode: "manual", ViewportWidth: tc.width, ViewportHeight: tc.height}
			rec := httptest.NewRecorder()
			writeBuild(rec, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/build", nil), req, []buildImage{input}, 0, func(*epub.Document) error {
				t.Fatal("published despite exceeding a limit")
				return nil
			})
			if rec.Code != http.StatusBadRequest || !bytes.Contains(rec.Body.Bytes(), []byte(tc.code)) {
				t.Fatalf("response = %d %s, want %s", rec.Code, rec.Body.String(), tc.code)
			}
			entries, err := os.ReadDir(dir)
			if err != nil || len(entries) != 0 {
				t.Fatalf("temporary files after failure: %v (%v)", entries, err)
			}
		})
	}

	t.Run("page limit after splitting", func(t *testing.T) {
		t.Setenv("EPUB_WEB_MAX_PAGES", "1")
		_, err := buildTestDocument(t, BuildRequest{NormalizeRaster: true}, []buildImage{
			rasterTestInput("spread.png", testPNGWithSize(t, 10, 5)),
		})
		if reqErr, ok := asRequestError(err); !ok || reqErr.code != "page_limit_exceeded" {
			t.Fatalf("expected page_limit_exceeded, got %v", err)
		}
	})
}

func rasterTestInput(name string, data []byte) buildImage {
	return buildImage{name: name, size: int64(len(data)), reader: bytes.NewReader(data)}
}
