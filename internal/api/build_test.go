package api

import (
	"bytes"
	"fmt"
	"image"
	"io"
	"slices"
	"strings"
	"testing"

	"github.com/publira/epub"
)

func buildTestDocument(t *testing.T, req BuildRequest, images []buildImage) (*epub.Document, error) {
	t.Helper()
	scratch := &buildScratch{ctx: t.Context()}
	t.Cleanup(scratch.close)
	return buildDocument(t.Context(), req, images, scratch)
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
		req     BuildRequest
		inputs  []image.Point
		want    []image.Point
		spreads []string
		split   []image.Point
		wantFit bool
	}{
		{
			name:    "default uses most frequent exact body size instead of cover or earlier square",
			req:     BuildRequest{Cover: true},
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
			req:     BuildRequest{Cover: true},
			inputs:  []image.Point{cover},
			want:    []image.Point{cover},
			wantFit: true,
		},
		{
			name:    "odd-width LTR spread uses left half first",
			req:     BuildRequest{Cover: true, Direction: "ltr"},
			inputs:  []image.Point{cover, spread},
			want:    []image.Point{left, left, left},
			spreads: []string{"center", "left", "right"},
			split:   []image.Point{left, right},
			wantFit: true,
		},
		{
			name:    "odd-width RTL spread uses right half first",
			req:     BuildRequest{Cover: true, Direction: "rtl"},
			inputs:  []image.Point{cover, spread},
			want:    []image.Point{right, right, right},
			spreads: []string{"center", "right", "left"},
			split:   []image.Point{right, left},
			wantFit: true,
		},
		{
			name:    "split halves count as two body pages",
			req:     BuildRequest{Direction: "ltr"},
			inputs:  []image.Point{square, image.Pt(70, 45)},
			want:    []image.Point{left, left, left},
			split:   []image.Point{left, left},
			wantFit: true,
		},
		{
			name:    "manual viewport includes the cover",
			req:     BuildRequest{Cover: true, ViewportMode: "manual", ViewportWidth: "120", ViewportHeight: "90"},
			inputs:  []image.Point{cover, portrait},
			want:    []image.Point{manual, manual},
			wantFit: true,
		},
		{
			name:   "original keeps per-page dimensions including split halves",
			req:    BuildRequest{Cover: true, Direction: "ltr", ViewportMode: "original"},
			inputs: []image.Point{cover, portrait, spread},
			want:   []image.Point{cover, portrait, left, right},
			split:  []image.Point{left, right},
		},
		{
			name:   "reflowable ignores viewport settings",
			req:    BuildRequest{Cover: true, Layout: "reflowable", ViewportMode: "manual", ViewportWidth: "invalid"},
			inputs: []image.Point{cover, portrait},
			want:   []image.Point{cover, portrait},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			inputs := make([]buildImage, 0, len(tt.inputs))
			var originals [][]byte
			for i, dimensions := range tt.inputs {
				data := testPNGWithSize(t, dimensions.X, dimensions.Y)
				inputs = append(inputs, buildImage{name: fmt.Sprintf("image-%d.png", i), size: int64(len(data)), reader: bytes.NewReader(data)})
				if dimensions.X <= dimensions.Y || (tt.req.Cover && i == 0) {
					originals = append(originals, data)
				}
			}

			req := tt.req
			req.Title = "Viewport"
			req.Language = "en"
			doc, err := buildTestDocument(t, req, inputs)
			if err != nil {
				t.Fatal(err)
			}
			var encoded bytes.Buffer
			if err := epub.Encode(&encoded, doc); err != nil {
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
