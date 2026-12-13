package extract

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestExtractArchiveChecksResourceLimits(t *testing.T) {
	tests := []struct {
		name   string
		extras map[string][]byte
		opf    string
		want   error
	}{
		{
			name:   "oversized viewport document",
			extras: map[string][]byte{"book/large.xhtml": bytes.Repeat([]byte(" "), maxExtractXML+1)},
			opf:    `<package><manifest><item id="p" href="/book/large.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p"/></spine></package>`,
			want:   errExtractBounds,
		},
		{
			name:   "repeated viewport exceeds aggregate markup budget",
			extras: map[string][]byte{"book/large.xhtml": bytes.Repeat([]byte(" "), maxExtractXML)},
			opf: `<package><manifest><item id="p" href="large.xhtml" media-type="application/xhtml+xml"/></manifest><spine>` +
				strings.Repeat(`<itemref idref="p"/>`, maxSpineXML/maxExtractXML+1) + "</spine></package>",
			want: errExtractBounds,
		},
		{
			name:   "escaping archive path",
			extras: map[string][]byte{"../image.png": {1}},
			want:   errExtractBounds,
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var book bytes.Buffer
			writer := zip.NewWriter(&book)
			add := func(name string, content []byte) {
				t.Helper()
				entry, err := writer.Create(name)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := entry.Write(content); err != nil {
					t.Fatal(err)
				}
			}
			add("mimetype", []byte("application/epub+zip"))
			add("META-INF/container.xml", []byte(`<container><rootfiles><rootfile full-path="book/package.opf"/></rootfiles></container>`))
			add("book/package.opf", []byte(test.opf))
			for name, data := range test.extras {
				add(name, data)
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			_, err := decodeExtractBook(t.Context(), bytes.NewReader(book.Bytes()), int64(book.Len()))
			if !errors.Is(err, test.want) && !errors.Is(err, zip.ErrInsecurePath) {
				t.Fatalf("got %v, want %v", err, test.want)
			}
		})
	}
}

func TestExtractArchiveRejectsExcessiveEntryCount(t *testing.T) {
	var book bytes.Buffer
	writer := zip.NewWriter(&book)
	for i := range maxExtractEntries + 1 {
		if _, err := writer.Create(fmt.Sprintf("item-%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	_, err := decodeExtractBook(t.Context(), bytes.NewReader(book.Bytes()), int64(book.Len()))
	if !errors.Is(err, errExtractBounds) {
		t.Fatalf("got %v, want %v", err, errExtractBounds)
	}
}
