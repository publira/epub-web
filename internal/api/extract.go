package api

import (
	"archive/zip"
	"context"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/upload"
	"golang.org/x/sync/errgroup"
)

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
	reader := buildReader{ctx, input}
	if err := checkZipDirectoryCount(reader, size); err != nil {
		return nil, err
	}
	bounded := &zipDirectoryReader{reader, 2 << 20}
	directory, err := zip.NewReader(bounded, size)
	if err != nil {
		return nil, err
	}
	bounded.remaining = -1
	if err := checkExtractMarkup(directory.File); err != nil {
		return nil, err
	}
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

// The EPUB decoder reads viewport markup into memory and can revisit the same
// XHTML on several spine entries. Check the package before invoking it.
func checkExtractMarkup(entries []*zip.File) error {
	if len(entries) > maxExtractEntries {
		return errExtractBounds
	}
	files := make(map[string]*zip.File, len(entries))
	for _, entry := range entries {
		if entry.UncompressedSize64 > maxExtractEntry || len(entry.Name) > 1024 ||
			!filepath.IsLocal(entry.Name) || strings.Contains(entry.Name, "\\") {
			return errExtractBounds
		}
		name := path.Clean(entry.Name)
		if files[name] != nil {
			return zip.ErrFormat
		}
		files[name] = entry
	}
	if f := files["mimetype"]; f == nil || f.UncompressedSize64 > maxExtractXML {
		return zip.ErrFormat
	}
	var container struct {
		Rootfiles []struct {
			Path string `xml:"full-path,attr"`
		} `xml:"rootfiles>rootfile"`
	}
	if err := readExtractXML(files["META-INF/container.xml"], &container); err != nil {
		return err
	}
	if len(container.Rootfiles) == 0 {
		return zip.ErrFormat
	}
	opfPath := path.Clean(container.Rootfiles[0].Path)
	var pkg struct {
		Items []struct {
			ID   string `xml:"id,attr"`
			Href string `xml:"href,attr"`
			MIME string `xml:"media-type,attr"`
		} `xml:"manifest>item"`
		Spine []struct {
			ID string `xml:"idref,attr"`
		} `xml:"spine>itemref"`
	}
	if err := readExtractXML(files[opfPath], &pkg); err != nil {
		return err
	}
	if len(pkg.Items) > maxExtractEntries || len(pkg.Spine) > maxExtractEntries {
		return errExtractBounds
	}
	sizes := make(map[string]uint64)
	for _, item := range pkg.Items {
		if !strings.Contains(strings.ToLower(item.MIME), "xhtml") {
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
				return errExtractBounds
			}
			sizes[item.ID] = max(sizes[item.ID], f.UncompressedSize64)
		}
	}
	var spineBytes uint64
	for _, page := range pkg.Spine {
		spineBytes += sizes[page.ID]
	}
	if spineBytes > maxSpineXML {
		return errExtractBounds
	}
	return nil
}

func extractPackageHref(opf, href string) string {
	if strings.HasPrefix(href, "/") {
		return path.Clean(href[1:])
	}
	return path.Join(path.Dir(opf), href)
}

func readExtractXML(file *zip.File, dest any) error {
	if file == nil || file.UncompressedSize64 > maxExtractXML {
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

type extractImage struct {
	upload.File
	MimeType string `json:"mimeType"`
}

type extractDownload struct {
	Filename string `json:"filename"`
	URL      string `json:"url"`
}

func handleObjectExtract(w http.ResponseWriter, r *http.Request) {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	ctx := r.Context()
	withObjectInputs(w, r, func(s upload.Service) (upload.Conversion, error) {
		return s.Begin(ctx, request.Project, request.Assets, upload.Extract)
	}, func(conversion upload.Conversion, files []objectInput) {
		if err := publishExtraction(w, r, request.Project, conversion, files[0]); err != nil {
			if ctx.Err() != nil {
				err = ctx.Err()
			}
			if !writeHandledRequestError(w, err) {
				writeUploadError(w, err)
			}
		}
	})
}

func publishExtraction(w http.ResponseWriter, r *http.Request, project uuid.UUID, conversion upload.Conversion, input objectInput) error {
	ctx := r.Context()
	extracted, err := extractSpineImageRefs(ctx, input.reader, input.info.Name)
	if err != nil {
		return err
	}
	if len(extracted.refs) == 0 {
		return newBadRequestError("no_images_found", "No image files were found.", nil)
	}
	if len(extracted.refs) > upload.MaxAssets {
		return upload.ErrQuota
	}

	images := make([]extractImage, len(extracted.refs))
	files := make([]upload.File, len(images))
	var total int64
	for i, ref := range extracted.refs {
		name := path.Base(ref.Href)
		mimeType := strings.TrimSpace(ref.Asset.MimeType)
		if _, _, err := mime.ParseMediaType(mimeType); err != nil || len(mimeType) > 127 ||
			ref.Asset.Size == 0 || len(name) > 255 || strings.ContainsFunc(name, unicode.IsControl) ||
			!filepath.IsLocal(ref.Href) || strings.Contains(ref.Href, "\\") {
			return newBadRequestError("invalid_image", "Failed to read image metadata.", err)
		}
		id, err := uuid.NewRandom()
		if err != nil {
			return err
		}
		files[i] = upload.File{ID: id, Name: name, Size: int64(ref.Asset.Size)}
		images[i] = extractImage{File: files[i], MimeType: mimeType}
		total += files[i].Size
	}

	if err := conversion.ReserveImages(ctx, len(files), total); err != nil {
		return err
	}
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(min(4, config.Workers()))
	for i, ref := range extracted.refs {
		group.Go(func() error {
			f := files[i]
			return conversion.WriteImage(groupCtx, f, images[i].MimeType, formatContentDisposition(f.Name), func(out io.Writer) error {
				rc, err := ref.Asset.Open()
				if err != nil {
					return err
				}
				defer func() { _ = rc.Close() }()
				return copyExtractImage(groupCtx, out, rc, f.Size)
			})
		})
	}
	if err := group.Wait(); err != nil {
		return err
	}
	filename := extractZIPFilename(input.info.Name)
	signed, err := conversion.WriteZIP(ctx, formatContentDisposition(filename), func(out io.Writer) error {
		return writeExtractArchive(ctx, out, input.info.Name, extracted.refs)
	})
	if err != nil {
		return err
	}
	archive, err := conversion.PublishExtraction(ctx, files)
	if err != nil {
		return err
	}
	title := extracted.title
	if len(title) > 4096 {
		title = strings.ToValidUTF8(title[:4096], "")
	}
	// The result is already committed when the response begins.
	_ = writeUploadJSON(w, struct {
		extractDownload
		Project          uuid.UUID      `json:"project"`
		Archive          uuid.UUID      `json:"archive"`
		Images           []extractImage `json:"images"`
		ReadingDirection string         `json:"readingDirection"`
		SpreadStartIndex int            `json:"spreadStartIndex"`
		Title            string         `json:"title"`
	}{extractDownload{filename, signed.URL}, project, archive, images, extracted.readingDirection, extracted.spreadStartIndex, title})
	return nil
}

func copyExtractImage(ctx context.Context, out io.Writer, src io.Reader, size int64) error {
	n, err := io.Copy(out, io.LimitReader(extractReader{ctx, src}, size+1))
	if err == nil && n != size {
		return zip.ErrFormat
	}
	return err
}

type extractReader struct {
	context.Context
	io.Reader
}

func (r extractReader) Read(p []byte) (int, error) {
	if err := r.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(p)
}

// Image and archive links refresh access without relaying storage bytes.
var ExtractDownload http.Handler = withLog(withFetchSiteCheck(withTimeout(handleExtractDownload)))

func handleExtractDownload(w http.ResponseWriter, r *http.Request) {
	if !directRequest(w, r) {
		return
	}
	if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
		writeJSONError(w, http.StatusForbidden, "forbidden", "Only same-origin requests are allowed.")
		return
	}
	project, projectErr := uuid.Parse(r.URL.Query().Get("project"))
	id, idErr := uuid.Parse(r.URL.Query().Get("asset"))
	if projectErr != nil || idErr != nil || project == uuid.Nil || id == uuid.Nil {
		writeUploadError(w, upload.ErrInvalid)
		return
	}
	select {
	case uploadSlots <- struct{}{}:
		defer func() { <-uploadSlots }()
	default:
		writeUploadError(w, upload.ErrRate)
		return
	}
	service, err := uploadService(r)
	if err != nil {
		writeUploadError(w, err)
		return
	}
	signed, err := service.ExtractDownload(r.Context(), project, id)
	if err != nil {
		writeUploadError(w, err)
		return
	}
	w.Header().Set("Location", signed.URL)
	w.WriteHeader(http.StatusTemporaryRedirect)
}

var ExtractSelection http.Handler = withLog(withFetchSiteCheck(withObjectConversionLimit(handleExtractSelection)))

func handleExtractSelection(w http.ResponseWriter, r *http.Request) {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	ctx := r.Context()
	withObjectInputs(w, r, func(s upload.Service) (upload.Conversion, error) {
		return s.BeginSelection(ctx, request.Project, request.Assets)
	}, func(conversion upload.Conversion, files []objectInput) {
		const filename = "selected-images.zip"
		signed, err := conversion.WriteZIP(ctx, formatContentDisposition(filename), func(out io.Writer) error {
			archive := zip.NewWriter(out)
			for i, file := range files {
				entry, err := archive.CreateHeader(&zip.FileHeader{
					Name: fmt.Sprintf("%03d-%s", i+1, file.info.Name), Method: zip.Store,
				})
				if err != nil {
					return err
				}
				if err := copyExtractImage(ctx, entry, file.reader, file.info.Size); err != nil {
					return err
				}
			}
			return archive.Close()
		})
		if err != nil {
			writeUploadError(w, err)
			return
		}
		_ = writeUploadJSON(w, extractDownload{filename, signed.URL})
	})
}
