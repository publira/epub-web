package build

import (
	"errors"
	"image"
	"testing"

	"github.com/publira/epub"
)

func TestValidateBuildOptions(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_PAGES", "2")

	options, err := validateBuildOptions(Options{
		Layout: " PRE-PAGINATED ", Spread: " LEFT ",
		ViewportMode: " Manual ", ViewportWidth: " 600 ", ViewportHeight: "800",
	}, 1)
	if err != nil {
		t.Fatal(err)
	}
	if options.layout != epub.LayoutPrePaginated || options.spread != "left" ||
		options.viewportMode != "manual" || options.viewport != image.Pt(600, 800) {
		t.Fatalf("unexpected normalized options: %+v", options)
	}

	tests := []struct {
		name string
		req  Options
		want error
	}{
		{"cover index out of range", Options{Cover: true, CoverIndex: new(2)}, ErrImageOptions},
		{"blank pages count toward the page limit", Options{BlankPages: []BlankPageOptions{{BeforeImage: new(2)}}}, ErrPageLimit},
		{"unsupported image rotation", Options{ImageOptions: []ImageOptions{{Rotation: 45}, {}}}, ErrImageOptions},
		{"invalid manual viewport", Options{ViewportMode: "manual", ViewportWidth: "0", ViewportHeight: "10"}, ErrViewportDimensions},
		{"reflowable raster normalization", Options{Layout: "reflowable", NormalizeRaster: true}, ErrRasterMode},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := validateBuildOptions(tt.req, 2); !errors.Is(err, tt.want) {
				t.Fatalf("got %v, want %v", err, tt.want)
			}
		})
	}
}
