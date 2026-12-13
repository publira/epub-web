package extract

import (
	"strconv"
	"strings"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/publication"
)

// extractChapters keeps titles that can reach an extracted image. Chapter
// fragments cannot survive an image-only rebuild, so links use the first
// extracted image of the source spine page.
func extractChapters(doc *epub.Document, refs []epub.SpineImageReference) []publication.Chapter {
	if automaticTOC(doc) {
		return nil
	}

	firstImages := make(map[*epub.Page]int)
	for i, ref := range refs {
		if _, exists := firstImages[ref.Page]; !exists && ref.Page != nil {
			firstImages[ref.Page] = i
		}
	}

	var chapters []publication.Chapter
	textLeft := publication.MaxChapterText
	var collect func([]epub.TOCEntry, int)
	collect = func(entries []epub.TOCEntry, depth int) {
		for _, entry := range entries {
			if len(chapters) == publication.MaxChapters || textLeft == 0 {
				return
			}
			title := strings.TrimSpace(entry.Title)
			imageIndex, hasImage := firstImages[entry.Page]
			if !publication.ValidChapterTitle(title) || len(title) > textLeft ||
				(entry.Page != nil && !hasImage) {
				collect(entry.Children, depth)
				continue
			}

			var target *int
			if hasImage {
				target = &imageIndex
			} else if depth == publication.MaxChapterDepth || len(entry.Children) == 0 ||
				len(chapters)+1 == publication.MaxChapters || len(title) == textLeft {
				collect(entry.Children, depth)
				continue
			}

			start := len(chapters)
			chapters = append(chapters, publication.Chapter{Title: title, ImageIndex: target, Depth: depth})
			textLeft -= len(title)
			collect(entry.Children, min(depth+1, publication.MaxChapterDepth))
			if target == nil && len(chapters) == start+1 {
				chapters = chapters[:start]
				textLeft += len(title)
			}
		}
	}
	collect(doc.TOC, 0)
	return chapters
}

// The encoder's default numbered navigation needs no explicit markers.
func automaticTOC(doc *epub.Document) bool {
	if len(doc.TOC) != len(doc.Pages) {
		return false
	}
	for i, entry := range doc.TOC {
		if entry.Page != doc.Pages[i] || entry.Title != "Page "+strconv.Itoa(i+1) ||
			entry.Fragment != "" || len(entry.Children) != 0 {
			return false
		}
	}
	return true
}
