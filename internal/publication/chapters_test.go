package publication

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateChapters(t *testing.T) {
	for _, tt := range []struct {
		name     string
		chapters []Chapter
		valid    bool
	}{
		{name: "automatic navigation", valid: true},
		{
			name: "nested duplicate multilingual labels and targets",
			chapters: []Chapter{
				{Title: "Part I"},
				{Depth: 1, ImageIndex: new(0), Title: "章 & فصل"},
				{Depth: 2, ImageIndex: new(0), Title: "章 & فصل"},
				{ImageIndex: new(1), Title: "Part II"},
			},
			valid: true,
		},
		{name: "blank title", chapters: []Chapter{{ImageIndex: new(0), Title: "  "}}},
		{name: "oversized title", chapters: []Chapter{{ImageIndex: new(0), Title: strings.Repeat("章", 342)}}},
		{name: "invalid XML character", chapters: []Chapter{{ImageIndex: new(0), Title: "A\x00B"}}},
		{name: "outside image list", chapters: []Chapter{{ImageIndex: new(2), Title: "One"}}},
		{name: "negative image index", chapters: []Chapter{{ImageIndex: new(-1), Title: "One"}}},
		{name: "orphaned heading", chapters: []Chapter{{Title: "Part I"}}},
		{name: "orphaned child", chapters: []Chapter{{Depth: 1, ImageIndex: new(0), Title: "One"}}},
		{
			name: "out of spine order",
			chapters: []Chapter{
				{ImageIndex: new(1), Title: "Two"},
				{Depth: 1, ImageIndex: new(0), Title: "One"},
			},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := ValidateChapters(tt.chapters, 2)
			if tt.valid && err != nil {
				t.Fatal(err)
			}
			if !tt.valid && !errors.Is(err, ErrChapters) {
				t.Fatalf("expected ErrChapters, got %v", err)
			}
		})
	}
}
