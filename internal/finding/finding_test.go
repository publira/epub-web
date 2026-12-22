package finding

import (
	"archive/zip"
	"bytes"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"testing"

	"github.com/publira/epub"
	"github.com/publira/epub/profile/ebpaj"
	"github.com/publira/epub/profile/kadokawa"
	"github.com/publira/epub/profile/kindle"
)

func jpegAsset(t *testing.T, width, height int, progressive bool) *epub.Asset {
	t.Helper()
	var data bytes.Buffer
	if err := jpeg.Encode(&data, image.NewGray(image.Rect(0, 0, width, height)), nil); err != nil {
		t.Fatal(err)
	}
	if progressive {
		// The validators look for the marker of a progressive frame anywhere in
		// the file, and the standard library cannot encode such a JPEG.
		data.Write([]byte{0xff, 0xc2})
	}
	return &epub.Asset{
		MimeType: "image/jpeg",
		Size:     uint64(data.Len()),
		Open:     func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(data.Bytes())), nil },
	}
}

type validationCase struct {
	name  string
	href  string
	asset *epub.Asset
	want  Code
}

// Every finding comes from the installed library, so an update that changes the
// type of one fails here instead of turning the finding into Other.
func TestFromValidation(t *testing.T) {
	const imagePath = "item/image/p-001.jpg"
	style := &epub.Asset{MimeType: "text/css"}
	shared := []validationCase{
		{"image size", imagePath, &epub.Asset{MimeType: "image/jpeg", Size: 6 << 20}, ImageSize},
		{"progressive JPEG", imagePath, jpegAsset(t, 2, 2, true), ProgressiveJPEG},
		{"XHTML size", "item/xhtml/p-001.xhtml", &epub.Asset{MimeType: "application/xhtml+xml", Size: 256<<10 + 1}, XHTMLSize},
	}
	japanese := append([]validationCase{
		{"asset at the root", "style.css", style, AssetPath},
		{"asset in another directory", "other/style.css", style, AssetPath},
		{"image name", "item/image/P 1.jpg", &epub.Asset{MimeType: "image/jpeg"}, ImageName},
		{"image pixels", imagePath, jpegAsset(t, 2001, 2000, false), ImagePixels},
	}, shared...)

	for _, profile := range []struct {
		name      string
		validator epub.Validator
		cases     []validationCase
	}{
		{"ebpaj", ebpaj.New(), japanese},
		{"kadokawa", kadokawa.New(), japanese},
		{"kindle", kindle.New(), shared},
	} {
		for _, test := range profile.cases {
			t.Run(profile.name+"/"+test.name, func(t *testing.T) {
				results := profile.validator.ValidateAsset(test.href, test.asset)
				if len(results) != 1 {
					t.Fatalf("results = %v, want exactly one", results)
				}
				if got := FromValidation(results[0]); got != test.want {
					t.Fatalf("code = %q for %q, want %q", got, results[0], test.want)
				}
			})
		}
	}

	if got := FromValidation(errors.New("unrecognized finding")); got != Other {
		t.Fatalf("unrecognized finding = %q, want %q", got, Other)
	}
}

func TestFromDecodeWarning(t *testing.T) {
	const page = `<item id="page" href="page.xhtml" media-type="application/xhtml+xml"/>`
	for _, test := range []struct {
		name     string
		manifest string
		extra    string
		want     Code
	}{
		{"duplicate manifest ID", page + `<item id="page" href="other.xhtml" media-type="application/xhtml+xml"/>`, "", DuplicateManifest},
		{"duplicate manifest href", page + `<item id="other" href="page.xhtml" media-type="application/xhtml+xml"/>`, "", DuplicateManifest},
		{"undeclared archive file", page, "META-INF/encryption.xml", UndeclaredFile},
		{"unreadable navigation", page + `<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>`, "nav.xhtml", Navigation},
	} {
		t.Run(test.name, func(t *testing.T) {
			files := [][2]string{
				{"mimetype", "application/epub+zip"},
				{"META-INF/container.xml", `<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>`},
				{"book.opf", `<package version="3.0"><manifest>` + test.manifest + `</manifest><spine><itemref idref="page"/></spine></package>`},
				{"page.xhtml", "<html/>"},
			}
			if test.extra != "" {
				files = append(files, [2]string{test.extra, "<html><nav"})
			}
			var data bytes.Buffer
			archive := zip.NewWriter(&data)
			for _, file := range files {
				entry, err := archive.CreateHeader(&zip.FileHeader{Name: file[0], Method: zip.Store})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := io.WriteString(entry, file[1]); err != nil {
					t.Fatal(err)
				}
			}
			if err := archive.Close(); err != nil {
				t.Fatal(err)
			}

			doc, err := epub.Decode(bytes.NewReader(data.Bytes()), int64(data.Len()))
			if err != nil {
				t.Fatal(err)
			}
			if len(doc.WarningErrors) != 1 {
				t.Fatalf("warnings = %q, want exactly one", doc.WarningErrors)
			}
			if got := FromDecodeWarning(doc.WarningErrors[0]); got != test.want {
				t.Fatalf("code = %q for %q, want %q", got, doc.WarningErrors[0], test.want)
			}
		})
	}

	if got := FromDecodeWarning(errors.New("unrecognized warning")); got != Other {
		t.Fatalf("unrecognized warning = %q, want %q", got, Other)
	}
}
