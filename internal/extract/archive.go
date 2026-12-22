package extract

import (
	"archive/zip"
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
	"path"
	"path/filepath"
	"strings"

	"github.com/publira/epub"
)

type archiveReader struct {
	ctx context.Context
	io.ReaderAt
}

func (r archiveReader) ReadAt(p []byte, offset int64) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.ReaderAt.ReadAt(p, offset)
}

const (
	maxExtractEntries = 2048
	maxExtractBytes   = 512 << 20
	maxExtractEntry   = 64 << 20
	maxExtractXML     = 1 << 20
	maxSpineXML       = 16 << 20
)

var errExtractBounds = errors.New("EPUB exceeds extraction resource limits")

// Limit central directory reads before archive/zip walks the entries. The
// decoder's own count and uncompressed byte checks run after that walk.
type zipDirectoryReader struct {
	io.ReaderAt
	remaining int64
}

func (r *zipDirectoryReader) ReadAt(p []byte, offset int64) (int, error) {
	if r.remaining >= 0 {
		if int64(len(p)) > r.remaining {
			return 0, errExtractBounds
		}
		r.remaining -= int64(len(p))
	}
	return r.ReaderAt.ReadAt(p, offset)
}

func decodeExtractBook(ctx context.Context, input io.ReaderAt, size int64) (*epub.Document, error) {
	reader := archiveReader{ctx, input}
	if _, err := openExtractArchive(reader, size); err != nil {
		return nil, err
	}
	return decodeEPUB(reader, size)
}

// openExtractArchive checks the ZIP directory before the decoder walks it.
func openExtractArchive(reader io.ReaderAt, size int64) ([]*zip.File, error) {
	if err := checkZipDirectoryCount(reader, size); err != nil {
		return nil, err
	}
	bounded := &zipDirectoryReader{reader, 2 << 20}
	directory, err := zip.NewReader(bounded, size)
	if err != nil {
		return nil, err
	}
	bounded.remaining = -1
	return directory.File, checkExtractEntries(directory.File)
}

func decodeEPUB(reader io.ReaderAt, size int64) (*epub.Document, error) {
	doc, err := epub.Decode(reader, size, epub.WithMaxAssetCount(maxExtractEntries),
		epub.WithMaxTotalUncompressedSize(maxExtractBytes), epub.WithMaxIndividualAssetSize(maxExtractEntry),
		epub.WithMaxMarkupFileSize(maxExtractXML), epub.WithMaxSpineMarkupSize(maxSpineXML))
	if err != nil {
		return nil, err
	}
	return doc, checkSpineMarkup(doc)
}

// The decoder reads and limits the pages of fixed-layout publications only.
// Apply the same limits to reflowable pages, which are read later to find
// their images.
func checkSpineMarkup(doc *epub.Document) error {
	if len(doc.Pages) > maxExtractEntries {
		return errExtractBounds
	}
	var total uint64
	for _, page := range doc.Pages {
		asset := doc.Assets[page.Href]
		if asset == nil || !strings.Contains(strings.ToLower(asset.MimeType), "xhtml") {
			continue
		}
		total += asset.Size
		if asset.Size > maxExtractXML || total > maxSpineXML {
			return errExtractBounds
		}
	}
	return nil
}

// archive/zip can allocate from a ZIP64 record's declared count before it
// validates the archive. Check the count first, then cap actual reads above.
func checkZipDirectoryCount(reader io.ReaderAt, size int64) error {
	const endSize = 22
	tail := make([]byte, min(size, (1<<16)+endSize))
	offset := size - int64(len(tail))
	if _, err := reader.ReadAt(tail, offset); err != nil {
		return err
	}
	for i := len(tail) - endSize; i >= 0; i-- {
		end := tail[i:]
		if string(end[:4]) != "PK\x05\x06" {
			continue
		}
		if int(binary.LittleEndian.Uint16(end[20:])) > len(end)-endSize {
			return zip.ErrFormat
		}
		entries := uint64(binary.LittleEndian.Uint16(end[10:]))
		if entries == 0xffff || binary.LittleEndian.Uint32(end[12:]) == 0xffffffff ||
			binary.LittleEndian.Uint32(end[16:]) == 0xffffffff {
			var locator [20]byte
			if _, err := reader.ReadAt(locator[:], offset+int64(i)-int64(len(locator))); err != nil {
				return err
			}
			if string(locator[:4]) != "PK\x06\x07" {
				return zip.ErrFormat
			}
			var zip64 [56]byte
			if _, err := reader.ReadAt(zip64[:], int64(binary.LittleEndian.Uint64(locator[8:]))); err != nil {
				return err
			}
			if string(zip64[:4]) != "PK\x06\x06" {
				return zip.ErrFormat
			}
			entries = binary.LittleEndian.Uint64(zip64[32:])
		}
		if entries > maxExtractEntries {
			return errExtractBounds
		}
		return nil
	}
	return zip.ErrFormat
}

func checkExtractEntries(entries []*zip.File) error {
	names := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		if len(entry.Name) > 1024 || !filepath.IsLocal(entry.Name) || strings.Contains(entry.Name, "\\") {
			return errExtractBounds
		}
		name := path.Clean(entry.Name)
		if _, ok := names[name]; ok {
			return zip.ErrFormat
		}
		names[name] = struct{}{}
	}
	return nil
}

// packageMarkup holds what an inspection reports from the package document and
// [epub.Document] does not expose.
type packageMarkup struct {
	Version string `xml:"version,attr"`
	Items   []struct {
		Href string `xml:"href,attr"`
	} `xml:"manifest>item"`
	Spine struct {
		Direction string `xml:"page-progression-direction,attr"`
	} `xml:"spine"`
}

// readPackageMarkup returns the zero value for markup it cannot read. The
// decoder reports the reason.
func readPackageMarkup(entries []*zip.File) packageMarkup {
	files := make(map[string]*zip.File, len(entries))
	for _, entry := range entries {
		files[path.Clean(entry.Name)] = entry
	}
	var container struct {
		Rootfiles []struct {
			Path string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	var pkg packageMarkup
	if err := readExtractXML(files["META-INF/container.xml"], &container); err != nil || len(container.Rootfiles) == 0 {
		return pkg
	}
	if err := readExtractXML(files[path.Clean(container.Rootfiles[0].Path)], &pkg); err != nil {
		return packageMarkup{}
	}
	return pkg
}

func readExtractXML(file *zip.File, dest any) error {
	if file == nil {
		return zip.ErrFormat
	}
	if file.UncompressedSize64 > maxExtractXML {
		return errExtractBounds
	}
	reader, err := file.Open()
	if err != nil {
		return err
	}
	defer func() { _ = reader.Close() }()
	return xml.NewDecoder(io.LimitReader(reader, maxExtractXML)).Decode(dest)
}

func collectExtractRefs(ctx context.Context, doc *epub.Document) ([]epub.SpineImageReference, error) {
	var refs []epub.SpineImageReference
	var total uint64
	for _, page := range doc.Pages {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		part := *doc
		part.Pages = []*epub.Page{page}
		images, err := part.ExtractReferencedImagesFromSpine()
		if err != nil {
			return nil, err
		}
		if len(images) > maxExtractEntries-len(refs) {
			return nil, errExtractBounds
		}
		for _, image := range images {
			total += image.Asset.Size
		}
		if total > maxExtractBytes {
			return nil, errExtractBounds
		}
		refs = append(refs, images...)
	}
	return refs, nil
}
