// Package cbz writes comic book archives from ordered page images.
package cbz

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"time"
)

// MIMEType is the registered media type of a comic book ZIP archive.
const MIMEType = "application/vnd.comicbook+zip"

var ErrImageType = errors.New("unsupported comic page image type")

// extensions are chosen from the content type alone, so a name from an upload
// or an EPUB never reaches the archive.
var extensions = map[string]string{
	"image/gif":  "gif",
	"image/jpeg": "jpg",
	"image/png":  "png",
	"image/webp": "webp",
}

// modified is the earliest time a ZIP entry can hold. A fixed time makes the
// same pages produce the same archive.
var modified = time.Date(1980, time.January, 1, 0, 0, 0, 0, time.UTC)

// minDigits is the shortest page number. Longer books use as many digits as
// their last page, so readers that sort by name keep the order.
const minDigits = 3

// Page is one image of an archive.
type Page struct {
	// MIMEType must be identified from the image content.
	MIMEType string
	Size     int64
	Open     func() (io.ReadCloser, error)
}

// Write stores the pages in order without altering or recompressing them. It
// holds one copy buffer, whatever the size of the archive.
func Write(ctx context.Context, w io.Writer, pages []Page) error {
	digits := max(minDigits, len(strconv.Itoa(len(pages))))
	archive := zip.NewWriter(w)
	for i, page := range pages {
		if err := ctx.Err(); err != nil {
			return err
		}
		extension, ok := extensions[page.MIMEType]
		if !ok {
			return fmt.Errorf("%w: %q", ErrImageType, page.MIMEType)
		}
		entry, err := archive.CreateHeader(&zip.FileHeader{
			Name:     fmt.Sprintf("%0*d.%s", digits, i+1, extension),
			Method:   zip.Store,
			Modified: modified,
		})
		if err != nil {
			return err
		}
		if err := copyPage(ctx, entry, page); err != nil {
			return err
		}
	}
	return archive.Close()
}

func copyPage(ctx context.Context, w io.Writer, page Page) error {
	source, err := page.Open()
	if err != nil {
		return err
	}
	defer func() { _ = source.Close() }()
	n, err := io.Copy(w, io.LimitReader(contextReader{ctx, source}, page.Size+1))
	if err != nil {
		return err
	}
	if n != page.Size {
		return fmt.Errorf("comic page has %d bytes, expected %d", n, page.Size)
	}
	return nil
}

type contextReader struct {
	ctx context.Context
	io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}
