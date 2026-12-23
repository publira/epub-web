package build

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"image"
	"image/gif"
	"image/jpeg"
	"io"
	"slices"
	"testing"
)

type cbzPage struct {
	name string
	size image.Point
	data []byte
}

func readCBZ(t *testing.T, book *Book) []cbzPage {
	t.Helper()
	var encoded bytes.Buffer
	if err := book.WriteCBZ(&encoded); err != nil {
		t.Fatal(err)
	}
	archive, err := zip.NewReader(bytes.NewReader(encoded.Bytes()), int64(encoded.Len()))
	if err != nil {
		t.Fatal(err)
	}
	pages := make([]cbzPage, len(archive.File))
	for i, file := range archive.File {
		reader, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(reader)
		_ = reader.Close()
		if err != nil {
			t.Fatal(err)
		}
		config, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("%s: %v", file.Name, err)
		}
		pages[i] = cbzPage{file.Name, image.Pt(config.Width, config.Height), data}
	}
	return pages
}

func buildCBZ(t *testing.T, opts Options, images []Image) []cbzPage {
	t.Helper()
	opts.OutputFormat = OutputCBZ
	book, err := Prepare(t.Context(), opts, images, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	return readCBZ(t, book)
}

func TestWriteCBZPreservesMixedOriginals(t *testing.T) {
	raster := image.NewGray(image.Rect(0, 0, 3, 5))
	var jpegData, gifData bytes.Buffer
	if err := jpeg.Encode(&jpegData, raster, nil); err != nil {
		t.Fatal(err)
	}
	if err := gif.Encode(&gifData, raster, nil); err != nil {
		t.Fatal(err)
	}
	pngData := testPNGWithSize(t, 2, 3)
	webpData := []byte("RIFF\x1a\x00\x00\x00WEBPVP8L\x0d\x00\x00\x00\x2f\x00\x00\x00\x10\x07\x10\x11\x11\x88\x88\xfe\x07\x00")
	// Neither the names nor the folders of the inputs reach the archive.
	inputs := []Image{
		testImage("../../evil.png", jpegData.Bytes()),
		testImage("cover.html", pngData),
		testImage("a.jpg", gifData.Bytes()),
		testImage("b.webp", webpData),
	}
	// The default page size would frame these images in an EPUB, but leaves the
	// files of a CBZ alone. The cover keeps its position in the page order.
	for _, layout := range []string{"", "reflowable"} {
		pages := buildCBZ(t, Options{Cover: true, CoverIndex: new(1), Layout: layout, ViewportMode: "manual",
			ViewportWidth: "invalid"}, inputs)
		names := make([]string, len(pages))
		for i, page := range pages {
			names[i] = page.name
			source := inputs[i].Reader.(*bytes.Reader)
			original, err := io.ReadAll(io.NewSectionReader(source, 0, source.Size()))
			if err != nil || !bytes.Equal(page.data, original) {
				t.Errorf("%s was rewritten: %v", page.name, err)
			}
		}
		if !slices.Equal(names, []string{"001.jpg", "002.png", "003.gif", "004.webp"}) {
			t.Errorf("unexpected pages: %v", names)
		}
	}
}

func TestWriteCBZAppliesPageEdits(t *testing.T) {
	inputs := []Image{
		testImage("cover.png", testPNGWithSize(t, 8, 6)),
		testImage("spread.png", testPNGWithSize(t, 6, 3)),
		testImage("rotated.png", testPNGWithSize(t, 5, 7)),
		testImage("last.png", testPNGWithSize(t, 3, 3)),
	}
	opts := Options{
		Cover: true, Direction: "rtl",
		ImageOptions: []ImageOptions{{}, {}, {Rotation: 90, Split: "keep"}, {}},
		BlankPages:   []BlankPageOptions{{BeforeImage: new(3)}},
	}
	own := buildCBZ(t, opts, inputs)
	opts.NormalizeRaster, opts.ViewportMode = true, "manual"
	opts.ViewportWidth, opts.ViewportHeight = "30", "40"
	// Original quality keeps the source of a resized cover for EPUB
	// thumbnails, which is not a page.
	uniform := buildCBZ(t, opts, inputs)
	opts.ImageQualityOptions = ImageQualityOptions{
		ImagePreset: "custom", ImageMaxLongEdge: "20", ImageJPEGQuality: "80", ImageFormat: "jpeg",
	}
	compressed := buildCBZ(t, opts, inputs)

	sizes := func(pages []cbzPage) []image.Point {
		result := make([]image.Point, len(pages))
		for i, page := range pages {
			result[i] = page.size
		}
		return result
	}
	half := image.Pt(3, 3)
	if got, want := sizes(own), []image.Point{{X: 8, Y: 6}, half, half, {X: 7, Y: 5}, half, half}; !slices.Equal(got, want) {
		t.Errorf("page sizes = %v, want %v", got, want)
	}
	if got, want := sizes(uniform), slices.Repeat([]image.Point{{X: 30, Y: 40}}, 6); !slices.Equal(got, want) {
		t.Errorf("uniform page sizes = %v, want %v", got, want)
	}
	if got, want := sizes(compressed), slices.Repeat([]image.Point{{X: 15, Y: 20}}, 6); !slices.Equal(got, want) {
		t.Errorf("compressed page sizes = %v, want %v", got, want)
	}
	if name := compressed[5].name; name != "006.jpg" {
		t.Errorf("a re-encoded page is named %s", name)
	}
	// The marked pixel is at the left of the spread, which RTL reads last.
	for i, marked := range []bool{false, true} {
		page, _, err := image.Decode(bytes.NewReader(own[1+i].data))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, _, alpha := page.At(0, 0).RGBA(); (alpha != 0) != marked {
			t.Errorf("split half %d is out of order", i+1)
		}
	}
}

func TestCBZOptions(t *testing.T) {
	inputs := testImages(testPNG(t))
	for _, tc := range []struct {
		opts Options
		want error
	}{
		{Options{OutputFormat: "cbr"}, ErrOutputFormat},
		{Options{OutputFormat: OutputCBZ, Profile: "kindle"}, ErrProfile},
		{Options{OutputFormat: OutputCBZ, NormalizeRaster: true, ViewportMode: "original"}, ErrRasterMode},
	} {
		if _, err := Prepare(t.Context(), tc.opts, inputs, 0); !errors.Is(err, tc.want) {
			t.Errorf("%+v: got %v, want %v", tc.opts, err, tc.want)
		}
	}
}

func TestWriteCBZStopsOnCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	book, err := Prepare(ctx, Options{OutputFormat: OutputCBZ}, testImages(testPNG(t), testPNG(t)), 0)
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	cancel()
	if err := book.WriteCBZ(io.Discard); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
}
