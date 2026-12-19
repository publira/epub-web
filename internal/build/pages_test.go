package build

import (
	"image"
	"slices"
	"testing"
)

func TestPlanBuildPages(t *testing.T) {
	sources := []buildImageInfo{
		{size: image.Pt(4, 6)},
		{size: image.Pt(7, 4)},
		{size: image.Pt(8, 4)},
	}
	options := Options{
		BlankPages: []BlankPageOptions{{BeforeImage: new(1), Placement: "left"}},
		Cover:      true, CoverIndex: new(2), Direction: "rtl",
	}

	plan, count, err := planBuildPages(sources, "right", options)
	if err != nil {
		t.Fatal(err)
	}
	if count != 5 || len(plan) != 4 {
		t.Fatalf("got %d logical pages from %d entries, want 5 from 4", count, len(plan))
	}
	if !plan[1].blank || plan[1].pages[0].spread != "left" || !plan[3].cover || len(plan[3].pages) != 1 {
		t.Fatalf("unexpected blank or cover placement: %+v", plan)
	}
	wantSplit := []buildPage{{image.Pt(4, 4), "right"}, {image.Pt(3, 4), "left"}}
	if !slices.Equal(plan[2].pages, wantSplit) {
		t.Fatalf("got split %+v, want %+v", plan[2].pages, wantSplit)
	}
	if viewport := automaticBuildViewport(plan); viewport != sources[0].size {
		t.Fatalf("got viewport %v, want %v", viewport, sources[0].size)
	}
}
