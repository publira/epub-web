package build

import (
	"archive/zip"
	"bytes"
	"errors"
	"image"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/publication"
)

func TestBuildDocument_SetsLanguage(t *testing.T) {
	inputs := testImages(testPNG(t))
	doc, err := buildTestDocument(t, Options{Title: "book", Direction: "rtl", Spread: "right", Language: "ja"}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	if doc.Metadata.Language != "ja" {
		t.Fatalf("expected language %q, got %q", "ja", doc.Metadata.Language)
	}
}

func TestBuildDocument_SetsCover(t *testing.T) {
	inputs := testImages(testPNG(t), testPNGWithSize(t, 20, 20))
	doc, err := buildTestDocument(t, Options{Title: "book", Direction: "rtl", Spread: "right", Language: "ja", Cover: true}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	if doc.Metadata.CoverAssetID == "" {
		t.Fatal("expected CoverAssetID to be set")
	}
	if len(doc.Pages) != 2 {
		t.Fatalf("expected 2 pages, got %d", len(doc.Pages))
	}
	if doc.Pages[0].Type != epub.PageTypeCover {
		t.Fatalf("expected first page type %q, got %q", epub.PageTypeCover, doc.Pages[0].Type)
	}
}

func TestBuildDocument_NoImages(t *testing.T) {
	_, err := buildTestDocument(t, Options{Title: "x", Direction: "rtl", Spread: "right"}, nil)
	if err == nil {
		t.Fatal("expected error for no images")
	}

	if !errors.Is(err, ErrNoImages) {
		t.Fatalf("expected ErrNoImages, got %v", err)
	}
}

func TestBuildDocument_AuthorIsOptional(t *testing.T) {
	inputs := testImages(testPNG(t))
	doc, err := buildTestDocument(t, Options{Title: "book", Direction: "rtl", Spread: "right"}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	if len(doc.Metadata.Creators) != 0 {
		t.Fatalf("expected no creators, got %d", len(doc.Metadata.Creators))
	}
}

func TestBuildDocument_SetsAuthorCreators(t *testing.T) {
	inputs := testImages(testPNG(t))
	doc, err := buildTestDocument(t, Options{Title: "book", Authors: []string{"Alice", "Bob"}, Direction: "rtl", Spread: "right"}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	if len(doc.Metadata.Creators) != 2 {
		t.Fatalf("expected 2 creators, got %d", len(doc.Metadata.Creators))
	}
	if doc.Metadata.Creators[0].Name != "Alice" {
		t.Fatalf("expected creator name %q, got %q", "Alice", doc.Metadata.Creators[0].Name)
	}
	if doc.Metadata.Creators[1].Name != "Bob" {
		t.Fatalf("expected creator name %q, got %q", "Bob", doc.Metadata.Creators[1].Name)
	}
}

func TestBuildDocument_RejectsInvalidLayout(t *testing.T) {
	inputs := testImages(testPNG(t))
	_, err := buildTestDocument(t, Options{Title: "book", Direction: "rtl", Layout: "fixed", Spread: "right"}, inputs)
	if err == nil {
		t.Fatal("expected error for invalid layout")
	}

	if !errors.Is(err, ErrLayout) {
		t.Fatalf("expected ErrLayout, got %v", err)
	}
}

func TestBuildDocument_RejectsInvalidSpread(t *testing.T) {
	inputs := testImages(testPNG(t))
	_, err := buildTestDocument(t, Options{Title: "book", Direction: "rtl", Layout: "pre-paginated", Spread: "none"}, inputs)
	if err == nil {
		t.Fatal("expected error for invalid spread")
	}

	if !errors.Is(err, ErrSpread) {
		t.Fatalf("expected ErrSpread, got %v", err)
	}
}

func TestBuildDocument_NormalizesBuildOptions(t *testing.T) {
	inputs := testImages(testPNG(t))
	doc, err := buildTestDocument(t, Options{Title: "book", Direction: "rtl", Layout: " Reflowable ", Spread: " RIGHT "}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	if doc.Layout != epub.LayoutReflowable {
		t.Fatalf("expected layout %v, got %v", epub.LayoutReflowable, doc.Layout)
	}
}

func TestBuildDocument_NormalizesSpreadAndAssignsPages(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 30, 30),
	)

	doc, err := buildTestDocument(t, Options{
		Title:     "book",
		Direction: "rtl",
		Layout:    " pre-paginated ",
		Spread:    " LEFT ",
	}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"center", "left", "right"})
}

func TestBuildDocument_RejectsAssetSizeLimit(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_ASSET_BYTES", "10")
	inputs := testImages(testPNG(t))

	_, err := buildTestDocument(t, Options{}, inputs)
	if err == nil {
		t.Fatal("expected error for asset size limit")
	}

	if !errors.Is(err, ErrAssetSize) {
		t.Fatalf("expected ErrAssetSize, got %v", err)
	}
}

func TestBuildDocument_PreservesOrder(t *testing.T) {
	inputs := testImages(testPNGWithSize(t, 10, 20), testPNGWithSize(t, 30, 40))

	doc, err := buildTestDocument(t, Options{Title: "ordered", Direction: "rtl", Spread: "right", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	refs, err := doc.ExtractReferencedImagesFromSpine()
	if err != nil {
		t.Fatalf("failed to extract spine refs: %v", err)
	}
	if len(refs) != 2 {
		t.Fatalf("expected %d refs, got %d", 2, len(refs))
	}

	want := []image.Point{image.Pt(10, 20), image.Pt(30, 40)}
	for i, ref := range refs {
		cfg, _, err := image.DecodeConfig(bytes.NewReader(readBuildAsset(t, ref.Asset)))
		if err != nil {
			t.Fatal(err)
		}
		if size := image.Pt(cfg.Width, cfg.Height); size != want[i] {
			t.Fatalf("image %d dimensions = %v, want %v", i, size, want[i])
		}
	}
}

func TestBuildDocument_AssignsSpreadFromRight(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 30, 30),
		testPNGWithSize(t, 40, 40),
	)

	doc, err := buildTestDocument(t, Options{Title: "spread-right", Direction: "rtl", Spread: "right", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"center", "right", "left", "right"})
}

func TestBuildDocument_AssignsSpreadFromLeft(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 30, 30),
		testPNGWithSize(t, 40, 40),
	)

	doc, err := buildTestDocument(t, Options{Title: "spread-left", Direction: "rtl", Spread: "left", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"center", "left", "right", "left"})
}

func TestBuildDocument_AssignsSpreadCenter(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 30, 30),
	)

	doc, err := buildTestDocument(t, Options{Title: "spread-center", Direction: "rtl", Spread: "center", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"center", "center", "center"})
}

func TestBuildDocument_LandscapeAutoDetect(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 60, 30), // landscape
		testPNGWithSize(t, 40, 40),
		testPNGWithSize(t, 50, 50),
	)
	doc, err := buildTestDocument(t, Options{Title: "landscape-auto", Direction: "rtl", Spread: "right", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"center", "center", "right", "left", "right", "left"})
}

func TestBuildDocument_LandscapeAtStart(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 40, 20), // landscape
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 30, 30),
	)
	doc, err := buildTestDocument(t, Options{Title: "landscape-start", Direction: "rtl", Spread: "right", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"right", "left", "right", "left"})
}

func TestBuildDocument_MultipleLandscape(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 40, 20), // landscape
		testPNGWithSize(t, 30, 30),
		testPNGWithSize(t, 60, 30), // landscape
		testPNGWithSize(t, 50, 50),
	)
	doc, err := buildTestDocument(t, Options{Title: "multi-landscape", Direction: "rtl", Spread: "right", Cover: false}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	assertPageSpreads(t, doc, []string{"center", "right", "left", "center", "right", "left", "right"})
}

func TestBuildDocument_LandscapeWithCover(t *testing.T) {
	inputs := testImages(
		testPNGWithSize(t, 10, 10),
		testPNGWithSize(t, 20, 20),
		testPNGWithSize(t, 60, 30), // landscape
		testPNGWithSize(t, 40, 40),
	)
	doc, err := buildTestDocument(t, Options{Title: "landscape-cover", Direction: "rtl", Spread: "right", Cover: true}, inputs)
	if err != nil {
		t.Fatalf("buildDocument failed: %v", err)
	}

	if len(doc.Pages) != 5 {
		t.Fatalf("expected 5 pages, got %d", len(doc.Pages))
	}
	if doc.Pages[0].Type != epub.PageTypeCover {
		t.Fatalf("expected first page type %q, got %q", epub.PageTypeCover, doc.Pages[0].Type)
	}
	assertPageSpreads(t, doc, []string{"center", "center", "right", "left", "right"})
}

func TestCalculatePageSpread(t *testing.T) {
	tests := []struct {
		name     string
		previous string
		spread   string
		want     string
	}{
		{name: "first page is centered", spread: "right", want: "center"},
		{name: "centered page restarts on the chosen right side", previous: "center", spread: "right", want: "right"},
		{name: "centered page restarts on the chosen left side", previous: "center", spread: "left", want: "left"},
		{name: "right page is followed by left", previous: "right", spread: "right", want: "left"},
		{name: "left page is followed by right", previous: "left", spread: "left", want: "right"},
		{name: "center setting keeps automatic pages centered", previous: "left", spread: "center", want: "center"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := calculatePageSpread(tt.previous, tt.spread)
			if got != tt.want {
				t.Fatalf("expected spread %q, got %q", tt.want, got)
			}
		})
	}
}

func TestBuildDocument_RejectsImageLongEdgeLimit(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_IMAGE_LONG_EDGE", "100")

	inputs := testImages(testPNGWithSize(t, 101, 10))

	_, err := buildTestDocument(t, Options{}, inputs)
	if err == nil {
		t.Fatal("expected error for image long edge limit")
	}

	if !errors.Is(err, ErrImageLongEdge) {
		t.Fatalf("expected ErrImageLongEdge, got %v", err)
	}
}

func assertPageSpreads(t *testing.T, doc *epub.Document, expected []string) {
	t.Helper()

	if len(doc.Pages) != len(expected) {
		t.Fatalf("expected %d pages, got %d", len(expected), len(doc.Pages))
	}

	for i := range expected {
		if doc.Pages[i].Spread != expected[i] {
			t.Fatalf("expected page[%d] spread %q, got %q", i, expected[i], doc.Pages[i].Spread)
		}
	}
}

func TestBuildChapterNavigation(t *testing.T) {
	for direction, firstSide := range map[string]string{"ltr": "left", "rtl": "right"} {
		t.Run(direction, func(t *testing.T) {
			inputs := testImages(testPNGWithSize(t, 40, 60), testPNGWithSize(t, 81, 60), testPNGWithSize(t, 45, 65), testPNGWithSize(t, 50, 75))
			book, err := Prepare(t.Context(), Options{
				Title:      "Chapter navigation",
				Language:   "ja",
				Direction:  direction,
				Cover:      true,
				CoverIndex: new(2),
				Chapters: []publication.Chapter{
					{Title: "目次"},
					{Depth: 1, Title: "章 & فصل", ImageIndex: new(0)},
					{Depth: 1, Title: "章 & فصل", ImageIndex: new(1)},
					{Depth: 2, Title: "Spread start", ImageIndex: new(1)},
					{Title: "Cover", ImageIndex: new(2)},
					{Title: "End", ImageIndex: new(3)},
				},
			}, inputs, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer book.Close()

			var output bytes.Buffer
			if err := book.WriteEPUB(&output); err != nil {
				t.Fatal(err)
			}
			doc, err := epub.Decode(bytes.NewReader(output.Bytes()), int64(output.Len()))
			if err != nil {
				t.Fatal(err)
			}
			if len(doc.Pages) != 5 || len(doc.TOC) != 3 || len(doc.TOC[0].Children) != 2 {
				t.Fatalf("unexpected spine or TOC: %d pages, %+v", len(doc.Pages), doc.TOC)
			}
			first, spread := doc.TOC[0].Children[0], doc.TOC[0].Children[1]
			if doc.TOC[0].Page != nil || first.Title != "章 & فصل" || first.Page != doc.Pages[0] ||
				spread.Title != first.Title || spread.Page != doc.Pages[1] || spread.Page.Spread != firstSide ||
				len(spread.Children) != 1 || spread.Children[0].Page != spread.Page ||
				doc.TOC[1].Page != doc.Pages[3] || doc.TOC[2].Page != doc.Pages[4] {
				t.Fatalf("chapter links do not match the spine: %+v", doc.TOC)
			}

			t.Run("EPUBCheck", func(t *testing.T) {
				checker, err := exec.LookPath("epubcheck")
				if err != nil {
					t.Skip("epubcheck is not on PATH")
				}
				filename := filepath.Join(t.TempDir(), "chapters.epub")
				if err := os.WriteFile(filename, output.Bytes(), 0o600); err != nil {
					t.Fatal(err)
				}
				if out, err := exec.CommandContext(t.Context(), checker, "--failonwarnings", filename).CombinedOutput(); err != nil {
					t.Fatalf("EPUBCheck: %v\n%s", err, out)
				}
			})
		})
	}
}

func TestBuildWithoutCover(t *testing.T) {
	for name, inputs := range map[string][]Image{
		"one image":  testImages(testPNGWithSize(t, 40, 60)),
		"two images": testImages(testPNGWithSize(t, 40, 60), testPNGWithSize(t, 40, 60)),
	} {
		t.Run(name, func(t *testing.T) {
			book, err := Prepare(t.Context(), Options{Title: "No cover", Language: "en"}, inputs, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer book.Close()

			var output bytes.Buffer
			if err := book.WriteEPUB(&output); err != nil {
				t.Fatal(err)
			}
			archive, err := zip.NewReader(bytes.NewReader(output.Bytes()), int64(output.Len()))
			if err != nil {
				t.Fatal(err)
			}
			nav, err := fs.ReadFile(archive, "item/nav.xhtml")
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(nav), `epub:type="cover"`) || !strings.Contains(string(nav), `epub:type="bodymatter"`) {
				t.Fatalf("unexpected landmarks:\n%s", nav)
			}

			t.Run("EPUBCheck", func(t *testing.T) {
				checker, err := exec.LookPath("epubcheck")
				if err != nil {
					t.Skip("epubcheck is not on PATH")
				}
				filename := filepath.Join(t.TempDir(), "no-cover.epub")
				if err := os.WriteFile(filename, output.Bytes(), 0o600); err != nil {
					t.Fatal(err)
				}
				if out, err := exec.CommandContext(t.Context(), checker, "--failonwarnings", filename).CombinedOutput(); err != nil {
					t.Fatalf("EPUBCheck: %v\n%s", err, out)
				}
			})
		})
	}
}
