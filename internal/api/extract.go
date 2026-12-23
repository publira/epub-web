package api

import (
	"io"
	"net/http"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode"
	"uuid"

	"github.com/publira/epub-web/internal/cbz"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/extract"
	"github.com/publira/epub-web/internal/publication"
	"github.com/publira/epub-web/internal/storage"
	"github.com/publira/epub-web/internal/upload"
	"golang.org/x/sync/errgroup"
)

type extractImage struct {
	upload.File
	extract.PageSettings
	MimeType string `json:"mimeType"`
}

// extractImageTypes are the only content types extracted images are stored with.
var extractImageTypes = []string{"image/gif", "image/jpeg", "image/png", "image/webp"}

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
	book, err := extract.Open(ctx, input.reader)
	if err != nil {
		return extractRequestError(err)
	}
	if len(book.Images) == 0 {
		return newBadRequestError("no_images_found", "No image files were found.", nil)
	}
	if len(book.Images) > upload.MaxAssets {
		return upload.ErrQuota
	}

	images := make([]extractImage, len(book.Images))
	files := make([]upload.File, len(images))
	var total int64
	for i, image := range book.Images {
		name := path.Base(image.Href)
		// The type comes from the image content, so stored objects are never
		// served as a type the EPUB declares, such as text/html.
		if !slices.Contains(extractImageTypes, image.MIMEType) ||
			image.Size == 0 || len(name) > 255 || strings.ContainsFunc(name, unicode.IsControl) ||
			!filepath.IsLocal(image.Href) || strings.Contains(image.Href, "\\") {
			return newBadRequestError("invalid_image", "Failed to read image metadata.", nil)
		}
		files[i] = upload.File{ID: uuid.NewV4(), Name: name, Size: image.Size}
		images[i] = extractImage{File: files[i], PageSettings: image.PageSettings, MimeType: image.MIMEType}
		total += files[i].Size
	}

	if err := conversion.ReserveImages(ctx, files, total); err != nil {
		return err
	}
	group, groupCtx := errgroup.WithContext(ctx)
	group.SetLimit(min(4, config.Workers()))
	for i, image := range book.Images {
		group.Go(func() error {
			f := files[i]
			return conversion.WriteImage(groupCtx, f, images[i].MimeType, formatContentDisposition(f.Name), func(out io.Writer) error {
				return image.Write(groupCtx, out)
			})
		})
	}
	if err := group.Wait(); err != nil {
		return err
	}
	filename := extractZIPFilename(input.info.Name)
	signed, err := conversion.WriteArchive(ctx, "application/zip", formatContentDisposition(filename), func(out io.Writer) error {
		return book.WriteZIP(ctx, out)
	})
	if err != nil {
		return err
	}
	archive, err := conversion.PublishExtraction(ctx, files)
	if err != nil {
		return err
	}
	title := book.Title
	if len(title) > 4096 {
		title = strings.ToValidUTF8(title[:4096], "")
	}
	// The result is already committed when the response begins.
	_ = writeUploadJSON(w, struct {
		extractDownload
		Project          uuid.UUID             `json:"project"`
		Archive          uuid.UUID             `json:"archive"`
		Images           []extractImage        `json:"images"`
		ReadingDirection string                `json:"readingDirection"`
		SpreadStartIndex int                   `json:"spreadStartIndex"`
		Title            string                `json:"title"`
		Metadata         extract.Metadata      `json:"metadata"`
		Chapters         []publication.Chapter `json:"chapters,omitempty"`
	}{extractDownload{filename, signed.URL}, project, archive, images, book.ReadingDirection, book.SpreadStartIndex, title, book.Metadata, book.Chapters})
	return nil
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
	if projectErr != nil || idErr != nil || project == uuid.Nil() || id == uuid.Nil() {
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
	var signed storage.SignedRequest
	if kind := r.URL.Query().Get("kind"); kind != "" {
		signed, err = service.DraftDownload(r.Context(), upload.DraftRef{Project: project, Asset: id, Kind: kind})
	} else {
		signed, err = service.ExtractDownload(r.Context(), project, id)
	}
	if err != nil {
		writeUploadError(w, err)
		return
	}
	w.Header().Set("Location", signed.URL)
	w.WriteHeader(http.StatusTemporaryRedirect)
}

var ExtractSelection http.Handler = withLog(withFetchSiteCheck(withObjectConversionLimit(handleExtractSelection)))

func handleExtractSelection(w http.ResponseWriter, r *http.Request) {
	var request struct {
		uploadRefs
		Format string `json:"format"`
		Title  string `json:"title"`
	}
	if err := readUploadJSON(w, r, &request); err != nil {
		writeUploadError(w, err)
		return
	}
	contentType, extension, write := "application/zip", ".zip", extract.WriteSelectionZIP
	switch request.Format {
	case "", "zip":
	case "cbz":
		contentType, extension, write = cbz.MIMEType, ".cbz", extract.WriteSelectionCBZ
	default:
		writeUploadError(w, upload.ErrInvalid)
		return
	}
	filename := archiveFilename(request.Title, "selected-images", extension)
	ctx := r.Context()
	withObjectInputs(w, r, func(s upload.Service) (upload.Conversion, error) {
		return s.BeginSelection(ctx, request.Project, request.Assets)
	}, func(conversion upload.Conversion, files []objectInput) {
		signed, err := conversion.WriteArchive(ctx, contentType, formatContentDisposition(filename), func(out io.Writer) error {
			images := make([]extract.SelectionImage, len(files))
			for i, file := range files {
				images[i] = extract.SelectionImage{Name: file.info.Name, Size: file.info.Size, Reader: file.reader}
			}
			return write(ctx, out, images)
		})
		if err != nil {
			writeUploadError(w, err)
			return
		}
		_ = writeUploadJSON(w, extractDownload{filename, signed.URL})
	})
}
