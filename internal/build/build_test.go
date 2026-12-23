package build

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"log/slog"
	"os"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/publira/epub"
)

func buildTestDocument(t *testing.T, req Options, images []Image) (*epub.Document, error) {
	t.Helper()
	book, err := Prepare(t.Context(), req, images, 0)
	if err != nil {
		return nil, err
	}
	t.Cleanup(book.Close)
	return book.doc, nil
}

func TestBuildLogsImageFailureWithoutFilename(t *testing.T) {
	var logs strings.Builder
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })

	const filename = "private-title.png"
	data := testPNGWithSize(t, 3, 2)
	// Preserve the image dimensions while truncating the encoded pixels.
	truncated := data[:bytes.Index(data, []byte("IDAT"))+len("IDAT")]
	inputs := []Image{testImage("first.png", data), testImage(filename, truncated)}
	req := Options{ImageOptions: []ImageOptions{{}, {Rotation: 90}}}
	if _, err := buildTestDocument(t, req, inputs); !errors.Is(err, ErrAddImage) {
		t.Fatalf("expected a failure adding the image, got %v", err)
	}
	if !strings.Contains(logs.String(), "operation=add_image input_index=1 error_class=truncated_input") || strings.Contains(logs.String(), filename) {
		t.Fatalf("unexpected build failure log: %s", logs.String())
	}
}

func TestBuildViewport(t *testing.T) {
	cover := image.Pt(100, 65)
	portrait := image.Pt(40, 60)
	square := image.Pt(50, 50)
	left := image.Pt(35, 45)
	right := image.Pt(36, 45)
	spread := image.Pt(71, 45)
	manual := image.Pt(120, 90)

	tests := []struct {
		name    string
		req     Options
		inputs  []image.Point
		want    []image.Point
		spreads []string
		split   []image.Point
		wantFit bool
	}{
		{
			name:    "default uses most frequent exact body size instead of cover or earlier square",
			req:     Options{Cover: true},
			inputs:  []image.Point{cover, square, portrait, left, portrait},
			want:    []image.Point{portrait, portrait, portrait, portrait, portrait},
			wantFit: true,
		},
		{
			name:    "tie goes to first matching page even when another size reaches that count first",
			inputs:  []image.Point{square, portrait, portrait, square},
			want:    []image.Point{square, square, square, square},
			wantFit: true,
		},
		{
			name:    "identical images",
			inputs:  []image.Point{portrait, portrait, portrait},
			want:    []image.Point{portrait, portrait, portrait},
			wantFit: true,
		},
		{
			name:    "cover only uses unsplit cover",
			req:     Options{Cover: true},
			inputs:  []image.Point{cover},
			want:    []image.Point{cover},
			wantFit: true,
		},
		{
			name:    "odd-width LTR spread uses left half first",
			req:     Options{Cover: true, Direction: "ltr"},
			inputs:  []image.Point{cover, spread},
			want:    []image.Point{left, left, left},
			spreads: []string{"center", "left", "right"},
			split:   []image.Point{left, right},
			wantFit: true,
		},
		{
			name:    "odd-width RTL spread uses right half first",
			req:     Options{Cover: true, Direction: "rtl"},
			inputs:  []image.Point{cover, spread},
			want:    []image.Point{right, right, right},
			spreads: []string{"center", "right", "left"},
			split:   []image.Point{right, left},
			wantFit: true,
		},
		{
			name:    "split halves count as two body pages",
			req:     Options{Direction: "ltr"},
			inputs:  []image.Point{square, image.Pt(70, 45)},
			want:    []image.Point{left, left, left},
			split:   []image.Point{left, left},
			wantFit: true,
		},
		{
			name:    "manual viewport includes the cover",
			req:     Options{Cover: true, ViewportMode: "manual", ViewportWidth: "120", ViewportHeight: "90"},
			inputs:  []image.Point{cover, portrait},
			want:    []image.Point{manual, manual},
			wantFit: true,
		},
		{
			name:   "original keeps per-page dimensions including split halves",
			req:    Options{Cover: true, Direction: "ltr", ViewportMode: "original"},
			inputs: []image.Point{cover, portrait, spread},
			want:   []image.Point{cover, portrait, left, right},
			split:  []image.Point{left, right},
		},
		{
			name:   "reflowable ignores viewport settings",
			req:    Options{Cover: true, Layout: "reflowable", ViewportMode: "manual", ViewportWidth: "invalid"},
			inputs: []image.Point{cover, portrait},
			want:   []image.Point{cover, portrait},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			inputs := make([]Image, 0, len(tt.inputs))
			var originals [][]byte
			for i, dimensions := range tt.inputs {
				data := testPNGWithSize(t, dimensions.X, dimensions.Y)
				inputs = append(inputs, Image{Name: fmt.Sprintf("image-%d.png", i), Size: int64(len(data)), Reader: bytes.NewReader(data)})
				if dimensions.X <= dimensions.Y || (tt.req.Cover && i == 0) {
					originals = append(originals, data)
				}
			}

			req := tt.req
			req.Title = "Viewport"
			req.Language = "en"
			book, err := Prepare(t.Context(), req, inputs, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer book.Close()
			var encoded bytes.Buffer
			if err := book.WriteEPUB(&encoded); err != nil {
				t.Fatal(err)
			}
			decoded, err := epub.Decode(bytes.NewReader(encoded.Bytes()), int64(encoded.Len()))
			if err != nil {
				t.Fatal(err)
			}
			refs, err := decoded.ExtractReferencedImagesFromSpine()
			if err != nil {
				t.Fatal(err)
			}
			if len(refs) != len(tt.want) {
				t.Fatalf("got %d pages, want %d", len(refs), len(tt.want))
			}
			if req.Cover && (decoded.Metadata.CoverAssetID != refs[0].Asset.ID || refs[0].Page.Type != epub.PageTypeCover) {
				t.Fatal("cover metadata and spine must refer to the original cover")
			}
			if req.Layout == "reflowable" {
				if decoded.Layout != epub.LayoutReflowable {
					t.Fatalf("got layout %v, want reflowable", decoded.Layout)
				}
			} else {
				for i, size := range tt.want {
					page := refs[i].Page
					if got := image.Pt(page.Width, page.Height); got != size {
						t.Errorf("viewport on page %d = %v, want %v", i, got, size)
					}
				}
			}
			if tt.spreads != nil {
				assertPageSpreads(t, decoded, tt.spreads)
				if decoded.Direction != req.Direction {
					t.Errorf("direction = %q, want %q", decoded.Direction, req.Direction)
				}
			}

			for i, ref := range refs {
				wrapper := string(readBuildAsset(t, decoded.Assets[ref.Page.Href]))
				fitsImage := strings.Count(wrapper, `preserveAspectRatio="xMidYMid meet"`) == 2
				if fitsImage != tt.wantFit {
					t.Errorf("page %d explicit centered fit = %t, want %t", i, fitsImage, tt.wantFit)
				}
				content := readBuildAsset(t, ref.Asset)
				if i < len(originals) && !slices.Equal(content, originals[i]) {
					t.Errorf("page %d image bytes changed", i)
				}
				if i >= len(originals) {
					cfg, _, err := image.DecodeConfig(bytes.NewReader(content))
					if err != nil {
						t.Fatal(err)
					}
					want := tt.split[i-len(originals)]
					if got := image.Pt(cfg.Width, cfg.Height); got != want {
						t.Errorf("split image on page %d = %v, want %v", i, got, want)
					}
				}
			}
		})
	}
}

func TestBuildSplitRequiresTwoColumns(t *testing.T) {
	images := testImages(testPNGWithSize(t, 1, 4))
	options := Options{ImageOptions: []ImageOptions{{Split: "split"}}}
	if _, err := buildTestDocument(t, options, images); !errors.Is(err, ErrImageOptions) {
		t.Fatalf("expected ErrImageOptions for one-column image, got %v", err)
	}

	options.Cover = true
	doc, err := buildTestDocument(t, options, images)
	if err != nil {
		t.Fatal(err)
	}
	assertPageSpreads(t, doc, []string{"center"})
}

// hookedReader calls hook before each read of an image.
type hookedReader struct {
	io.ReaderAt
	hook func()
}

func (r hookedReader) ReadAt(p []byte, offset int64) (int, error) {
	r.hook()
	return r.ReaderAt.ReadAt(p, offset)
}

func hookImage(data []byte, hook func()) Image {
	input := testImage("page.png", data)
	input.Reader = hookedReader{input.Reader, hook}
	return input
}

func TestBuildValidationStopsEarly(t *testing.T) {
	t.Setenv("EPUB_WEB_WORKERS", "1")
	data := testPNG(t)
	for _, tc := range []struct {
		name  string
		first func(cancel func()) Image
		want  error
	}{
		{"after a failure", func(func()) Image { return testImage("broken.png", []byte("broken")) }, ErrImageDimensions},
		{"after a cancellation", func(cancel func()) Image { return hookImage(data, cancel) }, context.Canceled},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			later := 0
			images := []Image{tc.first(cancel)}
			for range 5 {
				images = append(images, hookImage(data, func() { later++ }))
			}
			if _, err := validateBuildImages(ctx, images, buildDimensionLimits{}); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			if later != 0 {
				t.Errorf("read later images %d times", later)
			}
		})
	}
}

func TestPrepareInterruptedBetweenPages(t *testing.T) {
	data := testPNGWithSize(t, 20, 30)
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	scratchFiles := func() int {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Error(err)
		}
		return len(entries)
	}
	for _, tc := range []struct {
		name string
		// The deadline passes in fake time, while the second image is read.
		interrupt func(ctx context.Context, cancel func())
		want      error
	}{
		{"canceled", func(_ context.Context, cancel func()) { cancel() }, context.Canceled},
		{"deadline", func(ctx context.Context, _ func()) { <-ctx.Done() }, context.DeadlineExceeded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
				defer cancel()
				interrupted, later := false, 0
				images := []Image{
					testImage("first.png", data),
					// Validation reads the images before the first page is encoded.
					hookImage(data, func() {
						if scratchFiles() > 0 {
							interrupted = true
							tc.interrupt(ctx, cancel)
						}
					}),
					hookImage(data, func() {
						if interrupted {
							later++
						}
					}),
				}
				opts := Options{ImageQualityOptions: ImageQualityOptions{ImagePreset: "standard", ImageFormat: "jpeg"}}
				book, err := Prepare(ctx, opts, images, 0)
				if book != nil {
					book.Close()
					t.Fatal("prepared an interrupted book")
				}
				if !errors.Is(err, tc.want) {
					t.Errorf("got %v, want %v", err, tc.want)
				}
				if !interrupted || later != 0 {
					t.Errorf("interrupted = %t, then read the next image %d times", interrupted, later)
				}
				if count := scratchFiles(); count != 0 {
					t.Errorf("left %d scratch files behind", count)
				}
			})
		})
	}
}

// stageImage counts the pixels that a stage reads after decoding.
type stageImage struct {
	image.Image
	reads int
}

func (i *stageImage) At(x, y int) color.Color {
	i.reads++
	return i.Image.At(x, y)
}

// decodeStageImage is the decoder of the "stage" test format.
var decodeStageImage func() image.Image

func init() {
	image.RegisterFormat("stage", "STAGE", func(io.Reader) (image.Image, error) {
		return decodeStageImage(), nil
	}, func(io.Reader) (image.Config, error) {
		return image.Config{ColorModel: color.RGBAModel, Width: 4, Height: 6}, nil
	})
}

func TestBuildStopsBetweenStages(t *testing.T) {
	newStage := func() *stageImage {
		return &stageImage{Image: image.NewRGBA(image.Rect(0, 0, 4, 6))}
	}

	t.Run("after decoding", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		stage := newStage()
		decodeStageImage = func() image.Image {
			cancel()
			return stage
		}
		opts := Options{ImageOptions: []ImageOptions{{Rotation: 90}}}
		book, err := Prepare(ctx, opts, []Image{testImage("page", []byte("STAGE"))}, 0)
		if book != nil {
			book.Close()
		}
		if !errors.Is(err, context.Canceled) || stage.reads != 0 {
			t.Fatalf("got %v after reading %d pixels", err, stage.reads)
		}
	})

	t.Run("before encoding", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		stage := newStage()
		scratch := &buildScratch{ctx: ctx}
		defer scratch.close()
		err := addEncodedBuildPage(&epub.Document{}, stage, "jpeg", 0, "center", image.Point{}, false, scratch)
		if !errors.Is(err, context.Canceled) || stage.reads != 0 {
			t.Fatalf("got %v after reading %d pixels", err, stage.reads)
		}
	})
}

func readBuildAsset(t *testing.T, asset *epub.Asset) []byte {
	t.Helper()
	r, err := asset.Open()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = r.Close() }()
	data, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func testImages(images ...[]byte) []Image {
	inputs := make([]Image, len(images))
	for i, image := range images {
		inputs[i] = testImage("page.png", image)
	}
	return inputs
}

func testPNG(t *testing.T) []byte {
	t.Helper()
	return testPNGWithSize(t, 1, 1)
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

func testImage(name string, data []byte) Image {
	return Image{Name: name, Size: int64(len(data)), Reader: bytes.NewReader(data)}
}
