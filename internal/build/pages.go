package build

import (
	"fmt"
	"image"
	"image/color"
)

type buildPage struct {
	dimensions image.Point
	spread     string
}

type buildImagePlan struct {
	pages      []buildPage
	imageIndex int
	cover      bool
	blank      bool
	rotation   int
	background color.Color
}

func buildPlacement(override, previous, spread, nextSplitSide string) string {
	if override != "" && override != "auto" {
		return override
	}
	placement := calculatePageSpread(previous, spread)
	if placement == nextSplitSide {
		// Give the preceding page its own spread so the split halves can pair.
		return "center"
	}
	return placement
}

func planBuildPages(sources []buildImageInfo, spread string, req Options) ([]buildImagePlan, int, error) {
	plan := make([]buildImagePlan, 0, len(sources)+len(req.BlankPages))
	pageCount := len(sources) + len(req.BlankPages)
	coverIndex := 0
	if req.CoverIndex != nil {
		coverIndex = *req.CoverIndex
	}
	blanks := req.BlankPages
	for i := 0; i <= len(sources); i++ {
		for len(blanks) > 0 && *blanks[0].BeforeImage == i {
			blank := blanks[0]
			plan = append(plan, buildImagePlan{
				blank: true, background: buildBackground(blank.Background),
				pages: []buildPage{{spread: blank.Placement}},
			})
			blanks = blanks[1:]
		}
		if i == len(sources) {
			break
		}
		var override ImageOptions
		if req.ImageOptions != nil {
			override = req.ImageOptions[i]
		}
		entry := buildImagePlan{imageIndex: i, rotation: override.Rotation, background: buildBackground(override.Background)}
		size := sources[i].size
		if entry.rotation%180 == 90 {
			size.X, size.Y = size.Y, size.X
		}
		switch {
		case req.Cover && i == coverIndex:
			entry.cover = true
			entry.pages = []buildPage{{size, "center"}}
		case shouldSplitBuildImage(size, req.SplitPolicy, override.Split):
			if size.X < 2 {
				return nil, 0, fmt.Errorf("%w: image %d needs at least two columns to split", ErrImageOptions, i+1)
			}
			leftWidth := size.X / 2
			entry.pages = []buildPage{
				{image.Pt(leftWidth, size.Y), "left"},
				{image.Pt(size.X-leftWidth, size.Y), "right"},
			}
			if req.Direction != "ltr" {
				entry.pages[0], entry.pages[1] = entry.pages[1], entry.pages[0]
			}
			pageCount++
		default:
			entry.pages = []buildPage{{size, override.Placement}}
		}
		plan = append(plan, entry)
	}
	assignBuildSpreads(plan, spread)
	return plan, pageCount, nil
}

func assignBuildSpreads(plan []buildImagePlan, spread string) {
	previous := ""
	for i, entry := range plan {
		if entry.cover {
			continue
		}
		if len(entry.pages) == 2 {
			previous = entry.pages[1].spread
			continue
		}
		nextSplitSide := ""
		if i+1 < len(plan) && len(plan[i+1].pages) == 2 {
			nextSplitSide = plan[i+1].pages[0].spread
		}
		page := &entry.pages[0]
		page.spread = buildPlacement(page.spread, previous, spread, nextSplitSide)
		previous = page.spread
	}
}

func shouldSplitBuildImage(size image.Point, policy, override string) bool {
	switch override {
	case "split":
		return true
	case "keep":
		return false
	default:
		return policy != "keep" && size.X > size.Y
	}
}

func automaticBuildViewport(plan []buildImagePlan) image.Point {
	counts := make(map[image.Point]int)
	var viewport image.Point
	for _, input := range plan {
		if input.blank {
			continue
		}
		if viewport == (image.Point{}) {
			viewport = input.pages[0].dimensions
		}
		if input.cover {
			continue
		}
		for _, page := range input.pages {
			counts[page.dimensions]++
		}
	}

	// Count first, then walk in spine order so a tie goes to the first page.
	best := 0
	for _, input := range plan {
		if input.cover || input.blank {
			continue
		}
		for _, page := range input.pages {
			if count := counts[page.dimensions]; count > best {
				best = count
				viewport = page.dimensions
			}
		}
	}
	return viewport
}

func calculatePageSpread(previous, spread string) string {
	if previous == "" || spread == "center" {
		return "center"
	}

	switch previous {
	case "right":
		return "left"
	case "left":
		return "right"
	default:
		return spread
	}
}
