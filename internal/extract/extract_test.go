package extract

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"io/fs"
	"slices"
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

	_, err := validateExtractRefs(t.Context(), refs)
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

	_, err := validateExtractRefs(t.Context(), refs)
	if err == nil {
		t.Fatal("expected error for image long edge limit")
	}

	if !errors.Is(err, ErrImageLongEdge) {
		t.Fatalf("expected ErrImageLongEdge, got %v", err)
	}
}

func TestValidateExtractRefsIdentifiesContentType(t *testing.T) {
	asset := func(mimeType string, data []byte) *epub.Asset {
		return &epub.Asset{
			MimeType: mimeType,
			Size:     uint64(len(data)),
			Open: func() (io.ReadCloser, error) {
				return io.NopCloser(bytes.NewReader(data)), nil
			},
		}
	}
	pngData := testPNGWithSize(t, 1, 1)
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	html := []byte(`<!DOCTYPE html><script>alert(1)</script>`)

	for _, unlimited := range []bool{false, true} {
		t.Run(fmt.Sprintf("unlimited=%t", unlimited), func(t *testing.T) {
			if unlimited {
				t.Setenv("EPUB_WEB_MAX_IMAGE_PIXELS", "0")
				t.Setenv("EPUB_WEB_MAX_IMAGE_LONG_EDGE", "0")
			}
			refs := []epub.SpineImageReference{
				{Href: "a.svg", Asset: asset("image/svg+xml", pngData)},
				{Href: "b.jpg", Asset: asset("image/jpeg", pngData)},
				{Href: "c.png", Asset: asset("image/png; charset=utf-8", pngData)},
			}
			got, err := validateExtractRefs(t.Context(), refs)
			if err != nil {
				t.Fatal(err)
			}
			if want := []string{"image/png", "image/png", "image/png"}; !slices.Equal(got, want) {
				t.Fatalf("content types = %q, want %q", got, want)
			}

			for _, tc := range []struct {
				name     string
				mimeType string
				data     []byte
			}{
				{"SVG", "image/svg+xml", svg},
				{"HTML declared as PNG", "image/png", html},
			} {
				refs := []epub.SpineImageReference{{Href: "page", Asset: asset(tc.mimeType, tc.data)}}
				if _, err := validateExtractRefs(t.Context(), refs); !errors.Is(err, ErrImageFormat) {
					t.Fatalf("%s: expected ErrImageFormat, got %v", tc.name, err)
				}
			}
		})
	}
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

func TestValidateExtractRefsStopsEarly(t *testing.T) {
	t.Setenv("EPUB_WEB_WORKERS", "1")
	data := testPNGWithSize(t, 1, 1)
	for _, tc := range []struct {
		name  string
		first func(cancel func()) io.Reader
		want  error
	}{
		{"after a failure", func(func()) io.Reader { return bytes.NewReader([]byte("broken")) }, ErrImageFormat},
		{"after a cancellation", func(cancel func()) io.Reader {
			reader := bytes.NewReader(data)
			return readerFunc(func(p []byte) (int, error) {
				cancel()
				// Leave the header incomplete, so that the decoder reads again.
				return reader.Read(p[:1])
			})
		}, context.Canceled},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			later := 0
			refs := []epub.SpineImageReference{{Href: "first", Asset: &epub.Asset{Open: func() (io.ReadCloser, error) {
				return io.NopCloser(tc.first(cancel)), nil
			}}}}
			for i := range 5 {
				refs = append(refs, epub.SpineImageReference{Href: fmt.Sprintf("later-%d", i), Asset: &epub.Asset{
					Open: func() (io.ReadCloser, error) {
						later++
						return io.NopCloser(bytes.NewReader(data)), nil
					},
				}})
			}
			if _, err := validateExtractRefs(ctx, refs); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			if later != 0 {
				t.Errorf("opened %d later images", later)
			}
		})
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

func TestWriteSelectionCBZIdentifiesPagesFromContent(t *testing.T) {
	first, second := testPNGWithSize(t, 2, 3), testPNGWithSize(t, 4, 5)
	selection := func(contents ...[]byte) []SelectionImage {
		images := make([]SelectionImage, len(contents))
		for i, data := range contents {
			images[i] = SelectionImage{Name: "../page.jpg", Size: int64(len(data)), Reader: bytes.NewReader(data)}
		}
		return images
	}
	var out bytes.Buffer
	if err := WriteSelectionCBZ(t.Context(), &out, selection(second, first)); err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(out.Bytes()), int64(out.Len()))
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range [][]byte{second, first} {
		name := fmt.Sprintf("%03d.png", i+1)
		if data, err := fs.ReadFile(archive, name); err != nil || !bytes.Equal(data, want) {
			t.Errorf("%s differs from the selected image: %v", name, err)
		}
	}
	if err := WriteSelectionCBZ(t.Context(), io.Discard, selection([]byte("<svg/>"))); !errors.Is(err, ErrImageFormat) {
		t.Errorf("unsupported image: got %v, want %v", err, ErrImageFormat)
	}
}
