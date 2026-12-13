package extract

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"
	"testing"

	"github.com/publira/epub"
)

func TestFindSpreadStartIndex(t *testing.T) {
	refs := func(spread string, count int) []epub.SpineImageReference {
		result := make([]epub.SpineImageReference, count)
		if count > 0 {
			result[0].Page = &epub.Page{Spread: spread}
		}
		return result
	}

	tests := []struct {
		name      string
		refs      []epub.SpineImageReference
		direction string
		want      int
	}{
		{name: "no pages", refs: refs("", 0), direction: "rtl", want: 0},
		{name: "one page", refs: refs("right", 1), direction: "rtl", want: 1},
		{name: "center page", refs: refs("center", 2), direction: "rtl", want: 1},
		{name: "RTL right start", refs: refs("right", 2), direction: "rtl", want: 0},
		{name: "RTL left start", refs: refs("left", 2), direction: "rtl", want: 1},
		{name: "LTR left start", refs: refs("left", 2), direction: "ltr", want: 0},
		{name: "LTR right start", refs: refs("right", 2), direction: "ltr", want: 1},
		{name: "unspecified spread", refs: refs("", 2), direction: "rtl", want: 0},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := findSpreadStartIndex(tt.refs, tt.direction); got != tt.want {
				t.Fatalf("expected spread start index %d, got %d", tt.want, got)
			}
		})
	}
}

func TestValidateExtractRefs_RejectsImagePixelsLimit(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_IMAGE_PIXELS", "1")

	imageData := testPNGWithSize(t, 2, 2)
	asset := &epub.Asset{
		MimeType: "image/png",
		Size:     uint64(len(imageData)),
		Open: func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(imageData)), nil
		},
	}
	refs := []epub.SpineImageReference{{Href: "item/image/p-001.png", Asset: asset}}

	err := validateExtractRefs(t.Context(), refs)
	if err == nil {
		t.Fatal("expected error for image pixel limit")
	}

	if !errors.Is(err, ErrImagePixels) {
		t.Fatalf("expected ErrImagePixels, got %v", err)
	}
}

func TestValidateExtractRefs_RejectsImageLongEdgeLimit(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_IMAGE_LONG_EDGE", "1")

	imageData := testPNGWithSize(t, 2, 1)
	asset := &epub.Asset{
		MimeType: "image/png",
		Size:     uint64(len(imageData)),
		Open: func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(imageData)), nil
		},
	}
	refs := []epub.SpineImageReference{{Href: "item/image/p-001.png", Asset: asset}}

	err := validateExtractRefs(t.Context(), refs)
	if err == nil {
		t.Fatal("expected error for image long edge limit")
	}

	if !errors.Is(err, ErrImageLongEdge) {
		t.Fatalf("expected ErrImageLongEdge, got %v", err)
	}
}

func testPNGWithSize(t *testing.T, width int, height int) []byte {
	t.Helper()

	img := image.NewNRGBA(image.Rect(0, 0, width, height))
	img.Set(0, 0, color.NRGBA{R: 1, G: 2, B: 3, A: 255})

	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("failed to encode png: %v", err)
	}

	return buf.Bytes()
}
