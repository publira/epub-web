package build

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/gif"
	"io"
	"slices"
	"testing"

	"github.com/publira/epub"
)

func TestBuildProfiles(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_IMAGE_PIXELS", "5000000")
	var gifImage bytes.Buffer
	if err := gif.Encode(&gifImage, image.NewPaletted(image.Rect(0, 0, 2, 3), color.Palette{color.White}), nil); err != nil {
		t.Fatal(err)
	}
	inputs := []Image{
		testImage("first.gif", gifImage.Bytes()),
		testImage("second.png", testPNGWithSize(t, 2000, 2001)),
	}
	tests := []struct {
		profile string
		want    []ProfileFinding
	}{
		{profile: ""},
		{profile: "none"},
		{profile: "ebpaj", want: []ProfileFinding{
			{Code: "imageName", Severity: "error", Path: "item/image/p-001.gif", Count: 1},
			{Code: "imagePixels", Severity: "error", Path: "item/image/p-002.png", Count: 1},
		}},
		{profile: "kadokawa", want: []ProfileFinding{
			{Code: "imagePixels", Severity: "error", Path: "item/image/p-002.png", Count: 1},
		}},
		{profile: "kindle", want: []ProfileFinding{}},
	}
	for _, test := range tests {
		t.Run("profile="+test.profile, func(t *testing.T) {
			book, err := Prepare(t.Context(), Options{Profile: test.profile, Title: "My book", Language: "en"}, inputs, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer book.Close()
			if test.want == nil {
				if book.Profile != nil || book.archive != nil {
					t.Fatal("default builds should have no publication profile report or temporary archive")
				}
			} else if book.Profile == nil || book.Profile.Profile != test.profile || !slices.Equal(book.Profile.Findings, test.want) {
				t.Fatalf("report = %+v, want findings %+v", book.Profile, test.want)
			}

			var output bytes.Buffer
			if err := book.WriteEPUB(&output); err != nil {
				t.Fatal(err)
			}
			doc, err := epub.Decode(bytes.NewReader(output.Bytes()), int64(output.Len()))
			if err != nil {
				t.Fatal(err)
			}
			if doc.Metadata.Title != "My book" || doc.Metadata.Language != "en" || len(doc.Pages) != 2 {
				t.Fatalf("unexpected title, language or page count: %q, %q, %d", doc.Metadata.Title, doc.Metadata.Language, len(doc.Pages))
			}
			if doc.Pages[0].Href != "item/xhtml/p-001.xhtml" || doc.Pages[1].Href != "item/xhtml/p-002.xhtml" {
				t.Fatalf("page order changed: %q, %q", doc.Pages[0].Href, doc.Pages[1].Href)
			}
			asset, err := doc.Assets["item/image/p-001.gif"].Open()
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = asset.Close() }()
			data, err := io.ReadAll(asset)
			if err != nil || !bytes.Equal(data, gifImage.Bytes()) {
				t.Fatalf("original image changed: %v", err)
			}
		})
	}
}

func TestBuildProfileChecksReencodedAssets(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_IMAGE_PIXELS", "5000000")
	book, err := Prepare(t.Context(), Options{
		Profile: "ebpaj",
		ImageQualityOptions: ImageQualityOptions{
			ImagePreset: "standard",
			ImageFormat: "jpeg",
		},
	}, testImages(testPNGWithSize(t, 2001, 2001)), 0)
	if err != nil {
		t.Fatal(err)
	}
	defer book.Close()
	if len(book.Profile.Findings) != 0 {
		t.Fatalf("report findings = %+v, want none after explicit optimization", book.Profile.Findings)
	}

	var output bytes.Buffer
	if err := book.WriteEPUB(&output); err != nil {
		t.Fatal(err)
	}
	doc, err := epub.Decode(bytes.NewReader(output.Bytes()), int64(output.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if doc.Assets["item/image/p-001.jpg"] == nil {
		t.Fatal("expected the EPUB to contain a JPEG")
	}
}

func TestBuildProfileScanLimit(t *testing.T) {
	doc := &epub.Document{Assets: map[string]*epub.Asset{
		"item/image/p-001.jpg": {
			MimeType: "image/jpeg",
			Size:     maxProfileImageBytes + 1,
			Open: func() (io.ReadCloser, error) {
				t.Fatal("oversized image must not be opened by the validator")
				return nil, nil
			},
		},
		"item/nav.xhtml": {MimeType: "application/xhtml+xml", Size: 256<<10 + 1},
	}}
	report, err := checkProfile(t.Context(), "kindle", doc)
	if err != nil {
		t.Fatal(err)
	}
	want := []ProfileFinding{
		{Code: "imageUnchecked", Severity: "warning", Count: 1, Path: "item/image/p-001.jpg"},
		{Code: "imageSize", Severity: "warning", Count: 1, Path: "item/image/p-001.jpg"},
		{Code: "xhtmlSize", Severity: "warning", Count: 1, Path: "item/nav.xhtml"},
	}
	if !slices.Equal(report.Findings, want) {
		t.Fatalf("findings = %+v, want %+v", report.Findings, want)
	}
}

func TestBuildProfileInvalidAndArchiveLimit(t *testing.T) {
	inputs := testImages(testPNG(t))
	if _, err := Prepare(t.Context(), Options{Profile: "unknown"}, inputs, 0); !errors.Is(err, ErrProfile) {
		t.Fatalf("invalid profile returned %v", err)
	}
	if _, err := Prepare(t.Context(), Options{Profile: "kindle"}, inputs, 16); !errors.Is(err, ErrScratchLimit) {
		t.Fatalf("archive limit returned %v", err)
	}
}
