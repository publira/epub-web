package extract

import (
	"archive/zip"
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
	"net/url"
	"path"
	"path/filepath"
	"slices"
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
	reader, _, err := prepareEPUB(ctx, input, size)
	if err != nil {
		return nil, err
	}
	return decodePreparedEPUB(reader, size)
}

func prepareEPUB(ctx context.Context, input io.ReaderAt, size int64) (io.ReaderAt, packageMarkup, error) {
	reader := archiveReader{ctx, input}
	if err := checkZipDirectoryCount(reader, size); err != nil {
		return nil, packageMarkup{}, err
	}
	bounded := &zipDirectoryReader{reader, 2 << 20}
	directory, err := zip.NewReader(bounded, size)
	if err != nil {
		return nil, packageMarkup{}, err
	}
	bounded.remaining = -1
	pkg, err := checkExtractMarkup(directory.File)
	return reader, pkg, err
}

func decodePreparedEPUB(reader io.ReaderAt, size int64) (*epub.Document, error) {
	return epub.Decode(reader, size, epub.WithMaxAssetCount(maxExtractEntries),
		epub.WithMaxTotalUncompressedSize(maxExtractBytes), epub.WithMaxIndividualAssetSize(maxExtractEntry))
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

type packageMarkup struct {
	XMLName xml.Name `xml:"package"`
	Version string   `xml:"version,attr"`
	Items   []struct {
		ID         string `xml:"id,attr"`
		Href       string `xml:"href,attr"`
		MIME       string `xml:"media-type,attr"`
		Properties string `xml:"properties,attr"`
	} `xml:"manifest>item"`
	Spine struct {
		Direction string `xml:"page-progression-direction,attr"`
		TOC       string `xml:"toc,attr"`
		Items     []struct {
			ID string `xml:"idref,attr"`
		} `xml:"itemref"`
	} `xml:"spine"`
}

// The EPUB decoder reads viewport markup into memory and can revisit the same
// XHTML on several spine entries. Check the package before invoking it.
func checkExtractMarkup(entries []*zip.File) (packageMarkup, error) {
	var pkg packageMarkup
	if len(entries) > maxExtractEntries {
		return pkg, errExtractBounds
	}
	files := make(map[string]*zip.File, len(entries))
	for _, entry := range entries {
		if entry.UncompressedSize64 > maxExtractEntry || len(entry.Name) > 1024 ||
			!filepath.IsLocal(entry.Name) || strings.Contains(entry.Name, "\\") {
			return pkg, errExtractBounds
		}
		name := path.Clean(entry.Name)
		if files[name] != nil {
			return pkg, zip.ErrFormat
		}
		files[name] = entry
	}
	if f := files["mimetype"]; f != nil && f.UncompressedSize64 > maxExtractXML {
		return pkg, errExtractBounds
	}
	var container struct {
		XMLName   xml.Name `xml:"container"`
		Rootfiles []struct {
			Path string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	if err := readExtractXML(files["META-INF/container.xml"], &container); err != nil {
		return pkg, &epub.DecodeError{Path: "META-INF/container.xml", Rule: "container-xml", Err: err}
	}
	if len(container.Rootfiles) == 0 {
		return pkg, epub.ErrOPFNotFound
	}
	opfPath := path.Clean(container.Rootfiles[0].Path)
	if err := readExtractXML(files[opfPath], &pkg); err != nil {
		return pkg, &epub.DecodeError{Path: opfPath, Rule: "opf-xml", Err: err}
	}
	if len(pkg.Items) > maxExtractEntries || len(pkg.Spine.Items) > maxExtractEntries {
		return pkg, errExtractBounds
	}

	sizes := make(map[string]uint64)
	for _, item := range pkg.Items {
		isXHTML := strings.Contains(strings.ToLower(item.MIME), "xhtml")
		if !isXHTML && item.ID != pkg.Spine.TOC && !slices.Contains(strings.Fields(item.Properties), "nav") {
			continue
		}
		href := extractPackageHref(opfPath, item.Href)
		if ref, err := url.Parse(item.Href); err == nil && ref.Path != "" {
			decoded := extractPackageHref(opfPath, ref.Path)
			if files[decoded] != nil {
				href = decoded
			}
		}
		if f := files[href]; f != nil {
			if f.UncompressedSize64 > maxExtractXML {
				return pkg, errExtractBounds
			}
			if isXHTML {
				sizes[item.ID] = max(sizes[item.ID], f.UncompressedSize64)
			}
		}
	}
	var spineBytes uint64
	for _, page := range pkg.Spine.Items {
		spineBytes += sizes[page.ID]
	}
	if spineBytes > maxSpineXML {
		return pkg, errExtractBounds
	}
	return pkg, nil
}

func extractPackageHref(opf, href string) string {
	if strings.HasPrefix(href, "/") {
		return path.Clean(href[1:])
	}
	return path.Join(path.Dir(opf), href)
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
