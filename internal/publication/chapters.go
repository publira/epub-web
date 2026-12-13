package publication

import (
	"errors"
	"strings"

	"github.com/publira/epub"
)

const (
	MaxChapters     = 256
	MaxChapterDepth = 7
	MaxChapterTitle = 1024
	MaxChapterText  = 16 << 10
	MaxChapterJSON  = 128 << 10
)

var ErrChapters = errors.New("invalid chapter markers")

// Chapter is an entry in depth-first order. ImageIndex is zero-based in the
// accompanying image list and is nil for an unlinked heading.
type Chapter struct {
	Title      string `json:"title"`
	ImageIndex *int   `json:"imageIndex,omitempty"`
	Depth      int    `json:"depth,omitempty"`
}

func ValidChapterTitle(title string) bool {
	return title != "" && len(title) <= MaxChapterTitle && validText(title)
}

func ValidateChapters(chapters []Chapter, imageCount int) error {
	if len(chapters) > MaxChapters {
		return ErrChapters
	}
	total, lastImage, maxDepth := 0, 0, 0
	for i, chapter := range chapters {
		title := strings.TrimSpace(chapter.Title)
		total += len(title)
		if total > MaxChapterText || !ValidChapterTitle(title) ||
			chapter.Depth < 0 || chapter.Depth > maxDepth || chapter.Depth > MaxChapterDepth {
			return ErrChapters
		}
		maxDepth = chapter.Depth + 1
		if index := chapter.ImageIndex; index != nil {
			if *index < lastImage || *index >= imageCount {
				return ErrChapters
			}
			lastImage = *index
		} else if i+1 == len(chapters) || chapters[i+1].Depth != maxDepth {
			return ErrChapters
		}
	}
	return nil
}

// BuildTOC translates validated markers to links to the first page of each
// input image in the final spine.
func BuildTOC(chapters []Chapter, firstPages []*epub.Page) []epub.TOCEntry {
	var toc []epub.TOCEntry
	levels := []*[]epub.TOCEntry{&toc}
	for _, chapter := range chapters {
		entry := epub.TOCEntry{Title: strings.TrimSpace(chapter.Title)}
		if chapter.ImageIndex != nil {
			entry.Page = firstPages[*chapter.ImageIndex]
		}
		level := levels[chapter.Depth]
		*level = append(*level, entry)
		levels = append(levels[:chapter.Depth+1], &(*level)[len(*level)-1].Children)
	}
	return toc
}
