package extract

import (
	"context"
	"errors"
	"image"
	"io"
	"maps"
	"math"
	"net/url"
	"slices"
	"strings"
	"unicode"

	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/finding"
	"github.com/publira/epub/profile/kindle"
)

const (
	maxInspectionDetails = 128
	maxImageHeaderBytes  = 256 << 10
	maxProfileImageBytes = 8 << 20
	maxProfileTotalBytes = 32 << 20
)

// Inspection reports the bounded checks that can be run on a publication locally.
type Inspection struct {
	Version         string             `json:"version"`
	Summary         *InspectionSummary `json:"summary,omitempty"`
	Findings        []Finding          `json:"findings"`
	OmittedFindings int                `json:"omittedFindings"`
}

type InspectionSummary struct {
	Metadata
	Direction        string               `json:"direction"`
	Cover            string               `json:"cover,omitempty"`
	SpineCount       int                  `json:"spineCount"`
	ImageCount       int                  `json:"imageCount"`
	SpineImageCount  *int                 `json:"spineImageCount,omitempty"`
	Images           []InspectionImage    `json:"images"`
	Viewports        []InspectionViewport `json:"viewports"`
	OmittedViewports int                  `json:"omittedViewports"`
}

type InspectionImage struct {
	Path       string    `json:"path"`
	MIMEType   string    `json:"mimeType"`
	Format     string    `json:"format,omitempty"`
	Dimensions *Viewport `json:"dimensions,omitempty"`
}

type InspectionViewport struct {
	Viewport
	Pages int `json:"pages"`
}

type Finding struct {
	Code     string `json:"code"`
	Severity string `json:"severity"`
	Location string `json:"location,omitempty"`
	Page     int    `json:"page,omitempty"`
}

func (r *Inspection) add(code, severity, location string, page int) {
	if len(r.Findings) >= maxInspectionDetails {
		r.OmittedFindings++
		return
	}
	r.Findings = append(r.Findings, Finding{code, severity, inspectionText(location), page})
}

// Inspect keeps document issues in the report even when decoding fails.
// Transport and cancellation errors are returned to the caller.
func Inspect(ctx context.Context, input Input) (*Inspection, error) {
	size, err := getFileSize(input)
	if err != nil {
		return nil, err
	}
	report := &Inspection{Findings: []Finding{}}
	reader := archiveReader{ctx, input}
	entries, err := openExtractArchive(reader, size)
	if err == nil {
		pkg := readPackageMarkup(entries)
		report.Version = inspectionText(pkg.Version)
		for _, item := range pkg.Items {
			href := strings.TrimSpace(item.Href)
			if ref, parseErr := url.Parse(href); parseErr == nil &&
				(ref.IsAbs() || ref.Host != "" || strings.HasPrefix(href, "//")) {
				report.add("externalManifestItem", "warning", "", 0)
				break
			}
		}
		var doc *epub.Document
		doc, err = decodeEPUB(reader, size)
		if err == nil {
			report.inspectDocument(ctx, doc, pkg.Spine.Direction)
		}
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		report.addDecodeFailure(err)
		report.add("checksUnavailable", "info", "", 0)
	}
	return report, nil
}

func (r *Inspection) addDecodeFailure(err error) {
	var assetCount *epub.MaxAssetCountExceededError
	var assetSize *epub.MaxIndividualAssetSizeExceededError
	var totalSize *epub.MaxTotalUncompressedSizeExceededError
	var markupSize *epub.MaxMarkupFileSizeExceededError
	var spineMarkupSize *epub.MaxSpineMarkupSizeExceededError
	if errors.Is(err, errExtractBounds) || errors.As(err, &assetCount) ||
		errors.As(err, &assetSize) || errors.As(err, &totalSize) ||
		errors.As(err, &markupSize) || errors.As(err, &spineMarkupSize) {
		r.add("archiveLimit", "error", "", 0)
		return
	}
	if errors.Is(err, epub.ErrOPFNotFound) {
		r.add("package", "error", "", 0)
		return
	}

	var decode *epub.DecodeError
	if !errors.As(err, &decode) {
		r.add("archive", "error", "", 0)
		return
	}
	code := "archive"
	switch decode.Rule {
	case "mimetype-first", "mimetype-compression", "mimetype-read", "mimetype-content":
		code = "mimetype"
	case "container-xml", "container-read", "container-file", "container-rootfile":
		code = "container"
	case "opf-file", "opf-read", "opf-xml", "manifest":
		code = "package"
	case "spine", "spine-idref":
		code = "spine"
	case "manifest-physical-existence", "asset-checksum":
		code = "manifestAsset"
	case "viewport-meta", "viewport-format", "viewport-width", "viewport-height", "viewport-file", "viewport-read":
		code = "invalidViewport"
	}
	r.add(code, "error", decode.Path, 0)
}

func (r *Inspection) inspectDocument(ctx context.Context, doc *epub.Document, direction string) {
	r.Summary = &InspectionSummary{
		Metadata: extractMetadata(doc), Direction: "default",
		SpineCount: len(doc.Pages), Images: []InspectionImage{}, Viewports: []InspectionViewport{},
	}
	summary := r.Summary
	switch direction = strings.TrimSpace(direction); direction {
	case "ltr", "rtl":
		summary.Direction = direction
	case "", "default":
	default:
		r.add("invalidDirection", "warning", "", 0)
	}
	if doc.Metadata.Title == "" || doc.Metadata.Language == "" || doc.Metadata.Identifier == "" {
		r.add("missingMetadata", "warning", "", 0)
	}
	for _, warning := range doc.WarningErrors {
		code := "packageWarning"
		switch finding.FromDecodeWarning(warning) {
		case finding.DuplicateManifest:
			code = "duplicateManifest"
		case finding.UndeclaredFile:
			// EPUB permits extra container metadata such as META-INF/encryption.xml.
			continue
		case finding.Navigation:
			code = "navigation"
		}
		r.add(code, "warning", "", 0)
	}
	r.inspectViewports(doc)
	dimensions := r.inspectAssets(ctx, doc)
	if summary.Cover == "" {
		r.add("missingCover", "warning", "", 0)
	}
	if ctx.Err() != nil {
		return
	}
	r.inspectSpineImages(ctx, doc, dimensions)
}

func (r *Inspection) inspectViewports(doc *epub.Document) {
	for _, page := range doc.Pages {
		if page.Type == epub.PageTypeCover && r.Summary.Cover == "" {
			r.Summary.Cover = inspectionText(page.Href)
		}
	}
	if !doc.IsPrePaginated() {
		return
	}

	counts := make(map[Viewport]int)
	for i, page := range doc.Pages {
		if page.Width <= 0 || page.Height <= 0 || page.Width > math.MaxInt32 || page.Height > math.MaxInt32 {
			r.add("viewportUnchecked", "info", page.Href, i+1)
			continue
		}
		counts[Viewport{page.Width, page.Height}]++
	}
	if len(counts) > 1 {
		r.add("mixedViewports", "warning", "", 0)
	}
	sizes := slices.SortedFunc(maps.Keys(counts), func(a, b Viewport) int {
		if a.Width != b.Width {
			return a.Width - b.Width
		}
		return a.Height - b.Height
	})
	r.Summary.OmittedViewports = max(0, len(sizes)-maxInspectionDetails)
	for _, size := range sizes[:min(len(sizes), maxInspectionDetails)] {
		r.Summary.Viewports = append(r.Summary.Viewports, InspectionViewport{size, counts[size]})
	}
}

func (r *Inspection) inspectAssets(ctx context.Context, doc *epub.Document) map[string]Viewport {
	summary := r.Summary
	dimensions := make(map[string]Viewport)
	profile := kindle.New()
	var profileBytes uint64
	for _, href := range slices.Sorted(maps.Keys(doc.Assets)) {
		if ctx.Err() != nil {
			break
		}
		asset := doc.Assets[href]
		mt := strings.ToLower(strings.TrimSpace(asset.MimeType))
		profileAsset := *asset
		profileAsset.Open = nil
		if strings.HasPrefix(mt, "image/") {
			if asset.ID == doc.Metadata.CoverAssetID {
				summary.Cover = inspectionText(href)
			}
			summary.ImageCount++
			detail := r.inspectImage(ctx, href, mt, asset)
			if detail.Dimensions != nil {
				dimensions[href] = *detail.Dimensions
			}
			// The Kindle validator reads the entire image for its JPEG check.
			// Give it an opener only for identified JPEGs within the budget.
			if detail.Format == "jpeg" {
				if asset.Size <= maxProfileImageBytes && profileBytes+asset.Size <= maxProfileTotalBytes {
					profileBytes += asset.Size
					profileAsset.Open = asset.Open
				} else {
					r.add("kindleProgressiveUnchecked", "info", href, 0)
				}
			} else if detail.Dimensions == nil && mt == "image/jpeg" {
				r.add("kindleProgressiveUnchecked", "info", href, 0)
			}
			if len(summary.Images) < maxInspectionDetails {
				summary.Images = append(summary.Images, detail)
			}
		}
		for _, warning := range profile.ValidateAsset(href, &profileAsset) {
			code := "kindleWarning"
			switch finding.FromValidation(warning) {
			case finding.ProgressiveJPEG:
				code = "kindleProgressive"
			case finding.ImageSize:
				code = "kindleImageSize"
			case finding.XHTMLSize:
				code = "kindleXHTMLSize"
			}
			r.add(code, "warning", href, 0)
		}
	}
	return dimensions
}

func (r *Inspection) inspectImage(ctx context.Context, href, mimeType string, asset *epub.Asset) InspectionImage {
	detail := InspectionImage{Path: inspectionText(href), MIMEType: inspectionText(mimeType)}
	reader, err := asset.Open()
	if err != nil {
		r.add("imageHeader", "warning", href, 0)
		return detail
	}
	defer func() { _ = reader.Close() }()
	limited := &io.LimitedReader{R: imageReader{ctx, reader}, N: maxImageHeaderBytes}
	cfg, format, err := image.DecodeConfig(limited)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > math.MaxInt32 || cfg.Height > math.MaxInt32 {
		switch {
		case limited.N == 0 && asset.Size > maxImageHeaderBytes:
			r.add("imageHeaderUnchecked", "info", href, 0)
		case slices.Contains([]string{"image/jpeg", "image/png", "image/gif", "image/webp"}, mimeType):
			r.add("imageHeader", "warning", href, 0)
		default:
			r.add("imageFormatUnchecked", "info", href, 0)
		}
		return detail
	}
	detail.Format = format
	detail.Dimensions = &Viewport{cfg.Width, cfg.Height}
	if mimeType != "image/"+format {
		r.add("imageTypeMismatch", "warning", href, 0)
	}
	if format == "webp" {
		r.add("webp", "warning", href, 0)
	}
	metrics := toImageMetrics(cfg)
	if (config.MaxImagePixels() > 0 && metrics.pixels > config.MaxImagePixels()) ||
		(config.MaxImageLongEdge() > 0 && metrics.longEdge > config.MaxImageLongEdge()) ||
		(config.MaxAssetBytes() > 0 && int64(asset.Size) > config.MaxAssetBytes()) {
		r.add("imageLimits", "warning", href, 0)
	}
	return detail
}

func (r *Inspection) inspectSpineImages(ctx context.Context, doc *epub.Document, dimensions map[string]Viewport) {
	refs, err := collectExtractRefs(ctx, doc)
	if err != nil {
		severity := "warning"
		if errors.Is(err, errExtractBounds) {
			severity = "info"
		}
		r.add("spineImagesUnchecked", severity, "", 0)
		return
	}
	count := len(refs)
	r.Summary.SpineImageCount = &count
	if count == 0 {
		r.add("noSpineImages", "info", "", 0)
	}
	if !doc.IsPrePaginated() {
		return
	}

	pageCounts := make(map[*epub.Page]int)
	for _, ref := range refs {
		pageCounts[ref.Page]++
	}
	compared := 0
	for _, ref := range refs {
		page := ref.Page
		dim, ok := dimensions[ref.Href]
		if !ok || pageCounts[page] != 1 || page.Width <= 0 || page.Height <= 0 ||
			page.Width > math.MaxInt32 || page.Height > math.MaxInt32 {
			continue
		}
		compared++
		// A difference above 10% may leave margins or crop the image,
		// depending on the reader and the document's styles.
		ratio := (float64(dim.Width) / float64(dim.Height)) / (float64(page.Width) / float64(page.Height))
		if ratio > 1.1 || ratio < 1/1.1 {
			r.add("aspectMismatch", "warning", ref.Href, page.Order+1)
		}
	}
	if compared < len(doc.Pages) {
		r.add("aspectUnchecked", "info", "", 0)
	}
}

func inspectionText(value string) string {
	value = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, value)
	const limit = 256
	if len(value) <= limit {
		return value
	}
	return strings.ToValidUTF8(value[:limit-len("…")], "") + "…"
}
