package build

import (
	"context"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
)

var ErrScratchLimit = errors.New("build scratch limit exceeded")

// EPUB assets keep their readers until encoding finishes. Keep re-encoded
// images in a single temporary file so they do not accumulate in memory.
type buildScratch struct {
	ctx   context.Context
	file  *os.File
	size  int64
	limit int64
}

func (s *buildScratch) close() {
	if s.file != nil {
		_ = s.file.Close()
		_ = os.Remove(s.file.Name())
		s.file = nil
	}
}

func (s *buildScratch) Write(p []byte) (int, error) {
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	if s.limit > 0 && int64(len(p)) > s.limit-s.size {
		return 0, ErrScratchLimit
	}
	if s.file == nil {
		file, err := os.CreateTemp("", "epub-web-build-*")
		if err != nil {
			return 0, err
		}
		s.file = file
	}
	n, err := s.file.Write(p)
	s.size += int64(n)
	return n, err
}

type buildReader struct {
	ctx context.Context
	io.ReaderAt
}

func (r buildReader) ReadAt(p []byte, offset int64) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.ReaderAt.ReadAt(p, offset)
}

func addEncodedBuildPage(doc *epub.Document, img image.Image, format string, jpegQuality int, spread string, viewport image.Point, cover bool, scratch *buildScratch) error {
	// Preparing the raster does not notice a cancellation.
	if err := scratch.ctx.Err(); err != nil {
		return err
	}
	offset := scratch.size
	var writer io.Writer = scratch
	if assetLimit := config.MaxAssetBytes(); assetLimit > 0 {
		writer = &buildAssetWriter{scratch, assetLimit}
	}
	if err := encodeBuildImage(writer, img, format, jpegQuality); err != nil {
		return err
	}
	size := scratch.size - offset
	reader := io.NewSectionReader(buildReader{scratch.ctx, scratch.file}, offset, size)
	return addBuildPage(doc, reader, size, spread, viewport, cover)
}

func encodeBuildImage(w io.Writer, img image.Image, format string, quality int) error {
	if format == "jpeg" {
		if quality == 0 {
			quality = 95
		}
		return jpeg.Encode(w, img, &jpeg.Options{Quality: quality})
	}
	return png.Encode(w, pngBuildRaster(img))
}
