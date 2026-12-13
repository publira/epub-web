package extract

import (
	"testing"

	"github.com/publira/epub"
)

func TestExtractChapterTargets(t *testing.T) {
	cover, text, illustrated := &epub.Page{Order: 0}, &epub.Page{Order: 1}, &epub.Page{Order: 2}
	pages := []*epub.Page{cover, text, illustrated}
	doc := &epub.Document{
		Pages: pages,
		TOC: []epub.TOCEntry{
			{Title: "Part One", Children: []epub.TOCEntry{
				{Title: "Introduction", Page: text, Children: []epub.TOCEntry{
					{Title: "Chapter One", Page: illustrated, Fragment: "start"},
				}},
			}},
			{Title: "Part Two", Children: []epub.TOCEntry{{Title: "Afterword", Page: text}}},
		},
	}
	refs := []epub.SpineImageReference{{Page: cover}, {Page: illustrated}, {Page: illustrated}}
	chapters := extractChapters(doc, refs)
	if len(chapters) != 2 || chapters[0].Title != "Part One" || chapters[0].ImageIndex != nil {
		t.Fatalf("expected a heading with one chapter, got %+v", chapters)
	}
	chapter := chapters[1]
	if chapter.Title != "Chapter One" || chapter.Depth != 1 || chapter.ImageIndex == nil || *chapter.ImageIndex != 1 {
		t.Fatalf("chapter should target the first image on its source page: %+v", chapter)
	}
}

func TestExtractLeavesAutomaticNavigationImplicit(t *testing.T) {
	pages := []*epub.Page{{Order: 0}, {Order: 1}}
	doc := &epub.Document{
		Pages: pages,
		TOC: []epub.TOCEntry{
			{Title: "Page 1", Page: pages[0]},
			{Title: "Page 2", Page: pages[1]},
		},
	}
	refs := []epub.SpineImageReference{{Page: pages[0]}, {Page: pages[1]}}
	if got := extractChapters(doc, refs); len(got) != 0 {
		t.Fatalf("automatic page labels should not become markers: %+v", got)
	}
}
