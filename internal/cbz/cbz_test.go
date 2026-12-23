package cbz

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"testing"
)

func testPage(mimeType string, data []byte) Page {
	return Page{MIMEType: mimeType, Size: int64(len(data)), Open: func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(data)), nil
	}}
}

func readArchive(t *testing.T, data []byte) (names []string, contents [][]byte) {
	t.Helper()
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range archive.File {
		if file.Method != zip.Store {
			t.Errorf("%s was recompressed", file.Name)
		}
		reader, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		// Reading to the end verifies the checksum.
		content, err := io.ReadAll(reader)
		if err != nil {
			t.Fatal(err)
		}
		_ = reader.Close()
		names = append(names, file.Name)
		contents = append(contents, content)
	}
	return names, contents
}

func TestWriteNamesPagesByOrderAndType(t *testing.T) {
	want := [][]byte{[]byte("webp"), []byte("jpeg"), []byte("png"), []byte("gif"), []byte("jpeg")}
	pages := []Page{
		testPage("image/webp", want[0]), testPage("image/jpeg", want[1]), testPage("image/png", want[2]),
		testPage("image/gif", want[3]), testPage("image/jpeg", want[4]),
	}
	var first, second bytes.Buffer
	for _, out := range []*bytes.Buffer{&first, &second} {
		if err := Write(t.Context(), out, pages); err != nil {
			t.Fatal(err)
		}
	}
	if !bytes.Equal(first.Bytes(), second.Bytes()) {
		t.Error("the same pages produced different archives")
	}
	names, contents := readArchive(t, first.Bytes())
	if !slices.Equal(names, []string{"001.webp", "002.jpg", "003.png", "004.gif", "005.jpg"}) {
		t.Errorf("unexpected names: %v", names)
	}
	if !slices.EqualFunc(contents, want, bytes.Equal) {
		t.Errorf("unexpected contents: %q", contents)
	}
}

func TestWriteSortsLargeBooksByName(t *testing.T) {
	pages := make([]Page, 1001)
	for i := range pages {
		pages[i] = testPage("image/png", fmt.Append(nil, i))
	}
	var out bytes.Buffer
	if err := Write(t.Context(), &out, pages); err != nil {
		t.Fatal(err)
	}
	names, contents := readArchive(t, out.Bytes())
	if len(names) != len(pages) || names[0] != "0001.png" || names[1000] != "1001.png" || !slices.IsSorted(names) {
		t.Errorf("names do not sort in page order: %v … %v", names[0], names[len(names)-1])
	}
	for i, content := range contents {
		if string(content) != fmt.Sprint(i) {
			t.Fatalf("page %d holds %q", i, content)
		}
	}
}

type zeroReader struct{}

func (zeroReader) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}

type countingWriter int64

func (w *countingWriter) Write(p []byte) (int, error) {
	*w += countingWriter(len(p))
	return len(p), nil
}

func TestWriteStreamsLargePages(t *testing.T) {
	const size = 64 << 20
	page := Page{MIMEType: "image/png", Size: size, Open: func() (io.ReadCloser, error) {
		return io.NopCloser(io.LimitReader(zeroReader{}, size)), nil
	}}
	pages := []Page{page, page, page, page}
	result := testing.Benchmark(func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			var out countingWriter
			if err := Write(b.Context(), &out, pages); err != nil {
				b.Fatal(err)
			}
			if out < 4*size {
				b.Fatalf("wrote %d bytes", out)
			}
		}
	})
	if allocated := result.AllocedBytesPerOp(); allocated > 1<<20 {
		t.Errorf("a 256 MiB archive allocated %d bytes", allocated)
	}
}

func TestWriteRejectsInvalidPages(t *testing.T) {
	for _, mimeType := range []string{"", "image/svg+xml", "text/html", "image/../../x"} {
		if err := Write(t.Context(), io.Discard, []Page{testPage(mimeType, []byte("x"))}); !errors.Is(err, ErrImageType) {
			t.Errorf("%q: %v", mimeType, err)
		}
	}
	for _, size := range []int64{1, 3} {
		page := testPage("image/png", []byte("xx"))
		page.Size = size
		if err := Write(t.Context(), io.Discard, []Page{page}); err == nil {
			t.Errorf("a page of 2 bytes was accepted as %d", size)
		}
	}
}

func TestWriteStopsOnCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	opened := 0
	pages := make([]Page, 3)
	for i := range pages {
		pages[i] = Page{MIMEType: "image/png", Size: 1 << 30, Open: func() (io.ReadCloser, error) {
			opened++
			cancel()
			return io.NopCloser(zeroReader{}), nil
		}}
	}
	var out countingWriter
	if err := Write(ctx, &out, pages); !errors.Is(err, context.Canceled) {
		t.Errorf("expected cancellation, got %v", err)
	}
	if opened != 1 || out > 1<<20 {
		t.Errorf("wrote %d bytes of %d pages after cancellation", out, opened)
	}
}
