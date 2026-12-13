package build

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"testing"

	"github.com/publira/epub"
)

func TestImageQualitySettings(t *testing.T) {
	limits := buildDimensionLimits{pixels: 2000, longEdge: 1500}
	for _, tc := range []struct {
		preset   string
		longEdge int
		quality  int
	}{
		{"original", 0, 0},
		{"high", 1500, 92},
		{"standard", 1500, 82},
		{"lightweight", 1280, 65},
	} {
		t.Run(tc.preset, func(t *testing.T) {
			got, err := parseImageQuality(ImageQualityOptions{ImagePreset: tc.preset}, limits)
			if err != nil || got.longEdge != tc.longEdge || got.jpeg != tc.quality {
				t.Fatalf("image settings = %+v, %v", got, err)
			}
		})
	}
	for _, opts := range []ImageQualityOptions{
		{ImagePreset: "unknown"},
		{ImagePreset: "lightweight", ImageMaxLongEdge: "10"},
		{ImagePreset: "original", ImageFormat: "jpeg"},
		{ImagePreset: "custom", ImageMaxLongEdge: "1501", ImageJPEGQuality: "85"},
		{ImagePreset: "custom", ImageMaxLongEdge: "500", ImageJPEGQuality: "101"},
		{ImagePreset: "custom", ImageMaxLongEdge: "500", ImageJPEGQuality: "0"},
		{ImagePreset: "custom", ImageMaxLongEdge: "1e2", ImageJPEGQuality: "85"},
		{ImagePreset: "custom", ImageMaxLongEdge: "500", ImageJPEGQuality: "85", ImageFormat: "webp"},
	} {
		if _, err := parseImageQuality(opts, limits); !errors.Is(err, ErrImageQuality) {
			t.Errorf("settings %+v: got %v, want ErrImageQuality", opts, err)
		}
	}
}

func TestBuildImageQualityOriginalAndTransparency(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 16, 8))
	src.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 128})
	var png bytes.Buffer
	if err := encodeBuildImage(&png, src, "png", 0); err != nil {
		t.Fatal(err)
	}
	input := testImage("alpha.png", png.Bytes())
	for _, tc := range []struct {
		name, format, edge, mime string
		size                     image.Point
		normalize                bool
	}{
		{"original", "", "", "image/png", image.Pt(16, 8), false},
		{"small PNG unchanged within cap", "auto", "32", "image/png", image.Pt(16, 8), false},
		{"automatic transparent resize", "auto", "8", "image/png", image.Pt(8, 4), false},
		{"transparent normalized canvas", "png", "8", "image/png", image.Pt(8, 8), true},
		{"explicit JPEG on white", "jpeg", "8", "image/jpeg", image.Pt(8, 4), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opts := Options{Cover: true}
			if tc.edge != "" {
				opts.ImageQualityOptions = ImageQualityOptions{
					ImagePreset: "custom", ImageMaxLongEdge: tc.edge, ImageJPEGQuality: "80", ImageFormat: tc.format,
				}
			}
			if tc.normalize {
				opts.NormalizeRaster = true
				opts.ViewportMode, opts.ViewportWidth, opts.ViewportHeight = "manual", "16", "16"
			}
			doc, err := buildTestDocument(t, opts, []Image{input})
			if err != nil {
				t.Fatal(err)
			}
			ref := qualitySpineImages(t, doc)[0]
			if ref.Asset.ID != doc.Metadata.CoverAssetID || ref.Asset.MimeType != tc.mime {
				t.Fatalf("cover asset = %q, %q", ref.Asset.ID, ref.Asset.MimeType)
			}
			data := readBuildAsset(t, ref.Asset)
			if tc.size == src.Bounds().Size() && !bytes.Equal(data, png.Bytes()) {
				t.Fatal("untouched source bytes changed")
			}
			img, _, err := image.Decode(bytes.NewReader(data))
			if err != nil || img.Bounds().Size() != tc.size {
				t.Fatalf("image = %v, err = %v, want dimensions %v", img, err, tc.size)
			}
			r, g, b, alpha := img.At(tc.size.X-1, 0).RGBA()
			if tc.format == "jpeg" {
				if r < 0xf000 || g < 0xf000 || b < 0xf000 || alpha != 0xffff {
					t.Fatalf("flattened RGBA = %x/%x/%x/%x, want white", r, g, b, alpha)
				}
			} else if alpha != 0 {
				t.Fatalf("alpha = %x, want transparent", alpha)
			}
		})
	}
}

func TestBuildImageQualityAfterSplitting(t *testing.T) {
	src := image.NewRGBA(image.Rect(0, 0, 199, 100))
	for y := range 100 {
		for x := range 199 {
			src.SetRGBA(x, y, color.RGBA{R: uint8(x * y), G: uint8(x * 13), B: uint8(y * 59), A: 255})
		}
	}
	var jpegInput bytes.Buffer
	if err := jpeg.Encode(&jpegInput, src, &jpeg.Options{Quality: 100}); err != nil {
		t.Fatal(err)
	}
	input := testImage("spread.jpg", jpegInput.Bytes())
	var sizes []int
	for _, quality := range []string{"92", "40"} {
		opts := Options{Direction: "rtl", ImageQualityOptions: ImageQualityOptions{
			ImagePreset: "custom", ImageMaxLongEdge: "40", ImageJPEGQuality: quality,
		}}
		doc, err := buildTestDocument(t, opts, []Image{input})
		if err != nil {
			t.Fatal(err)
		}
		assertPageSpreads(t, doc, []string{"right", "left"})
		total := 0
		for _, ref := range qualitySpineImages(t, doc) {
			data := readBuildAsset(t, ref.Asset)
			cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
			if err != nil || cfg.Width != 40 || cfg.Height != 40 {
				t.Fatalf("page JPEG configuration = %+v, %v", cfg, err)
			}
			total += len(data)
		}
		sizes = append(sizes, total)
	}
	if sizes[1] >= sizes[0] {
		t.Fatalf("lower JPEG quality did not reduce the bytes: %v", sizes)
	}
}

func TestBuildImageQualityChecksSourceLimitsBeforeResizing(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_IMAGE_PIXELS", "100")
	input := testImage("large.png", testPNGWithSize(t, 20, 20))
	opts := Options{ImageQualityOptions: ImageQualityOptions{
		ImagePreset: "custom", ImageMaxLongEdge: "4", ImageJPEGQuality: "80",
	}}
	if _, err := buildTestDocument(t, opts, []Image{input}); !errors.Is(err, ErrImagePixels) {
		t.Fatalf("expected the source pixel limit, got %v", err)
	}
}

func qualitySpineImages(t *testing.T, doc *epub.Document) []epub.SpineImageReference {
	t.Helper()
	refs, err := doc.ExtractReferencedImagesFromSpine()
	if err != nil {
		t.Fatal(err)
	}
	if len(refs) == 0 {
		t.Fatal("build contains no spine images")
	}
	return refs
}
