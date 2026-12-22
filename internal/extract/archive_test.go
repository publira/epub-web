package extract

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/publira/epub"
)

func TestExtractArchiveChecksResourceLimits(t *testing.T) {
	const page = `<html><head><meta name="viewport" content="width=10, height=20"/></head></html>`
	pad := func(size int) []byte {
		return append([]byte(page), bytes.Repeat([]byte(" "), size-len(page))...)
	}
	const fixed = `<metadata><meta property="rendition:layout">pre-paginated</meta></metadata>`
	const manifest = `<manifest><item id="p" href="/book/large.xhtml" media-type="application/xhtml+xml"/></manifest>`
	repeated := "<spine>" + strings.Repeat(`<itemref idref="p"/>`, maxSpineXML/maxExtractXML+1) + "</spine>"
	tests := []struct {
		name  string
		extra string
		data  []byte
		opf   string
		is    func(error) bool
	}{
		{
			name: "oversized fixed-layout page", extra: "book/large.xhtml", data: pad(maxExtractXML + 1),
			opf: fixed + manifest + `<spine><itemref idref="p"/></spine>`,
			is:  func(err error) bool { return errors.Is(err, &epub.MaxMarkupFileSizeExceededError{}) },
		},
		{
			name: "oversized reflowable page", extra: "book/large.xhtml", data: pad(maxExtractXML + 1),
			opf: manifest + `<spine><itemref idref="p"/></spine>`,
			is:  func(err error) bool { return errors.Is(err, errExtractBounds) },
		},
		{
			name: "repeated fixed-layout page exceeds the total", extra: "book/large.xhtml", data: pad(maxExtractXML),
			opf: fixed + manifest + repeated,
			is:  func(err error) bool { return errors.Is(err, &epub.MaxSpineMarkupSizeExceededError{}) },
		},
		{
			name: "repeated reflowable page exceeds the total", extra: "book/large.xhtml", data: pad(maxExtractXML),
			opf: manifest + repeated,
			is:  func(err error) bool { return errors.Is(err, errExtractBounds) },
		},
		{
			name: "too many spine entries", extra: "book/large.xhtml", data: []byte(page),
			opf: manifest + "<spine>" + strings.Repeat(`<itemref idref="p"/>`, maxExtractEntries+1) + "</spine>",
			is:  func(err error) bool { return errors.Is(err, errExtractBounds) },
		},
		{
			name: "escaping archive path", extra: "../image.png", data: []byte{1},
			is: func(err error) bool {
				return errors.Is(err, errExtractBounds) || errors.Is(err, zip.ErrInsecurePath)
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var book bytes.Buffer
			writer := zip.NewWriter(&book)
			for _, file := range []struct {
				name    string
				method  uint16
				content []byte
			}{
				{"mimetype", zip.Store, []byte("application/epub+zip")},
				{"META-INF/container.xml", zip.Deflate, []byte(`<container><rootfiles><rootfile full-path="book/package.opf"/></rootfiles></container>`)},
				{"book/package.opf", zip.Deflate, []byte("<package>" + test.opf + "</package>")},
				{test.extra, zip.Deflate, test.data},
			} {
				entry, err := writer.CreateHeader(&zip.FileHeader{Name: file.name, Method: file.method})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := entry.Write(file.content); err != nil {
					t.Fatal(err)
				}
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			if _, err := decodeExtractBook(t.Context(), bytes.NewReader(book.Bytes()), int64(book.Len())); !test.is(err) {
				t.Fatalf("got %v, want a resource limit error", err)
			}
			report, err := Inspect(t.Context(), bytes.NewReader(book.Bytes()))
			if err != nil || !slices.Contains(report.Findings, Finding{Code: "archiveLimit", Severity: "error"}) {
				t.Fatalf("report = %+v, error = %v, want an archive limit", report, err)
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
