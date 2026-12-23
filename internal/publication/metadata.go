// Package publication defines the EPUB metadata shared by Build and Extract.
package publication

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/publira/epub"
)

const (
	MaxMetadataBytes = 16 << 10
	maxTextBytes     = 4096
	maxValues        = 16
)

var ErrMetadata = errors.New("invalid publication metadata")

type Creator struct {
	Name   string `json:"name"`
	FileAs string `json:"fileAs,omitempty"`
}

type Metadata struct {
	Identifier           string    `json:"identifier,omitempty"`
	TitleFileAs          string    `json:"titleFileAs,omitempty"`
	Creators             []Creator `json:"creators,omitempty"`
	Publishers           []string  `json:"publishers,omitempty"`
	Descriptions         []string  `json:"descriptions,omitempty"`
	Subjects             []string  `json:"subjects,omitempty"`
	Rights               []string  `json:"rights,omitempty"`
	Contributors         []string  `json:"contributors,omitempty"`
	PublicationDate      string    `json:"publicationDate,omitempty"`
	RenditionSpread      string    `json:"renditionSpread,omitempty"`
	RenditionOrientation string    `json:"renditionOrientation,omitempty"`
}

func (m *Metadata) scalarFields() []*string {
	return []*string{&m.Identifier, &m.TitleFileAs, &m.PublicationDate, &m.RenditionSpread, &m.RenditionOrientation}
}

func (m *Metadata) listFields() []*[]string {
	return []*[]string{&m.Publishers, &m.Descriptions, &m.Subjects, &m.Rights, &m.Contributors}
}

func (m Metadata) Validate() error {
	data, err := json.Marshal(m)
	if err != nil || len(data) > MaxMetadataBytes || len(m.Creators) > maxValues {
		return ErrMetadata
	}
	for _, value := range m.scalarFields() {
		if !validText(*value) {
			return ErrMetadata
		}
	}
	for _, c := range m.Creators {
		if strings.TrimSpace(c.Name) == "" || !validText(c.Name) || !validText(c.FileAs) {
			return ErrMetadata
		}
	}
	for _, list := range m.listFields() {
		if len(*list) > maxValues {
			return ErrMetadata
		}
		for _, value := range *list {
			if !validText(value) {
				return ErrMetadata
			}
		}
	}
	if (m.RenditionSpread != "" && renditionSpread(m.RenditionSpread) == "") ||
		(m.RenditionOrientation != "" && renditionOrientation(m.RenditionOrientation) == "") {
		return ErrMetadata
	}
	return nil
}

// ValidateTitleAndAuthors applies the metadata text and count limits to the
// fields that a build request sends outside its metadata.
func ValidateTitleAndAuthors(title string, authors []string) error {
	if !validText(title) || len(authors) > maxValues || slices.ContainsFunc(authors, func(name string) bool {
		return !validText(name)
	}) {
		return ErrMetadata
	}
	return nil
}

func validText(s string) bool {
	return len(s) <= maxTextBytes && !strings.ContainsFunc(s, func(r rune) bool {
		return (r < 0x20 && r != '\t' && r != '\n' && r != '\r') || r == 0xfffe || r == 0xffff
	})
}

func renditionSpread(s string) string {
	switch s {
	case "none", "landscape", "portrait", "both", "auto":
		return s
	default:
		return ""
	}
}

func renditionOrientation(s string) string {
	switch s {
	case "landscape", "portrait", "auto":
		return s
	default:
		return ""
	}
}

// FromEPUB keeps whole values within the same limits that Build accepts.
// Skipping oversized values avoids changing the meaning of identifiers or text.
func FromEPUB(src epub.Metadata) (Metadata, bool) {
	var result Metadata
	omitted := false
	// Reserve space for object keys and list delimiters. Charge each value
	// for its actual JSON encoding, including escaping and list separators.
	budget := MaxMetadataBytes - 512
	keep := func(value string) bool {
		if validText(value) {
			encoded, _ := json.Marshal(value)
			if cost := len(encoded) + 1; cost <= budget {
				budget -= cost
				return true
			}
		}
		omitted = true
		return false
	}

	scalars := []string{src.Identifier, src.TitleFileAs, src.PublicationDate,
		renditionSpread(strings.ToLower(strings.TrimSpace(src.RenditionSpread))),
		renditionOrientation(strings.ToLower(strings.TrimSpace(src.RenditionOrientation)))}
	for i, field := range result.scalarFields() {
		if value := strings.TrimSpace(scalars[i]); value != "" && keep(value) {
			*field = value
		}
	}
	for _, c := range src.Creators {
		if len(result.Creators) >= maxValues {
			omitted = true
			break
		}
		name := strings.TrimSpace(c.Name)
		if name == "" || !keep(name) {
			continue
		}
		// The creator object also carries its field names.
		budget -= 32
		creator := Creator{Name: name}
		if fileAs := strings.TrimSpace(c.FileAs); fileAs != "" && keep(fileAs) {
			creator.FileAs = fileAs
		}
		result.Creators = append(result.Creators, creator)
	}
	lists := [][]string{src.Publishers, src.Descriptions, src.Subjects, src.Rights, src.Contributors}
	for i, field := range result.listFields() {
		for _, value := range lists[i] {
			if len(*field) >= maxValues {
				omitted = true
				break
			}
			if text := strings.TrimSpace(value); text != "" && keep(text) {
				*field = append(*field, text)
			}
		}
	}
	return result, omitted
}

func (m Metadata) EPUB(title, language string, authors []string) epub.Metadata {
	creators := make([]epub.Creator, 0, max(len(m.Creators), len(authors)))
	if m.Creators == nil {
		for _, name := range authors {
			creators = append(creators, epub.Creator{Name: name})
		}
	} else {
		for _, creator := range m.Creators {
			creators = append(creators, epub.Creator{Name: creator.Name, FileAs: creator.FileAs})
		}
	}
	return epub.Metadata{
		Title: title, Language: language, Creators: creators, TitleFileAs: m.TitleFileAs, Identifier: m.Identifier,
		Publishers: m.Publishers, Descriptions: m.Descriptions, Subjects: m.Subjects, Rights: m.Rights,
		Contributors: m.Contributors, PublicationDate: m.PublicationDate,
		RenditionSpread: m.RenditionSpread, RenditionOrientation: m.RenditionOrientation,
	}
}
