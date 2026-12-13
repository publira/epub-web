package build

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"

	"github.com/publira/epub"
	"github.com/publira/epub/profile/ebpaj"
	"github.com/publira/epub/profile/kadokawa"
	"github.com/publira/epub/profile/kindle"
)

var ErrProfile = errors.New("invalid publication profile")

const (
	maxProfileImageBytes = 8 << 20
	maxProfileScanBytes  = 128 << 20
)

type ProfileReport struct {
	Profile  string           `json:"profile"`
	Findings []ProfileFinding `json:"findings"`
}

type ProfileFinding struct {
	Code     string `json:"code"`
	Severity string `json:"severity"`
	Count    int    `json:"count"`
	Path     string `json:"path,omitempty"`
}

func (b *Book) validateProfile(ctx context.Context, profile string, limit int64) error {
	archive := &buildScratch{ctx: ctx, limit: limit}
	defer func() {
		if b.archive == nil {
			archive.close()
		}
	}()
	if err := b.WriteEPUB(archive); err != nil {
		return err
	}
	// Decode the exact archive that will be returned, including the generated
	// navigation XHTML. The prepared rasters are no longer needed.
	b.scratch.close()
	doc, err := epub.Decode(buildReader{ctx, archive.file}, archive.size)
	if err != nil {
		return err
	}

	report, err := checkProfile(ctx, profile, doc)
	if err != nil {
		return err
	}
	b.archive = archive
	b.Profile = report
	return nil
}

func checkProfile(ctx context.Context, profile string, doc *epub.Document) (*ProfileReport, error) {
	var validator epub.Validator
	switch profile {
	case "ebpaj":
		validator = ebpaj.New()
	case "kadokawa":
		validator = kadokawa.New()
	case "kindle":
		validator = kindle.New()
	default:
		return nil, ErrProfile
	}

	report := &ProfileReport{Profile: profile, Findings: []ProfileFinding{}}
	add := func(code, severity, href string) {
		for i := range report.Findings {
			finding := &report.Findings[i]
			if finding.Code == code && finding.Severity == severity {
				finding.Count++
				return
			}
		}
		report.Findings = append(report.Findings, ProfileFinding{Code: code, Severity: severity, Count: 1, Path: href})
	}
	check := func(href string, findings []error) {
		for _, finding := range findings {
			severity := "error"
			if _, ok := errors.AsType[*epub.ValidationWarningError](finding); ok {
				severity = "warning"
			}
			add(profileFindingCode(finding), severity, href)
		}
	}

	check("", validator.ValidateDocument(doc))
	var scanned uint64
	for _, href := range slices.Sorted(maps.Keys(doc.Assets)) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		asset := *doc.Assets[href]
		isImage := strings.HasPrefix(asset.MimeType, "image/")
		needsScan := isImage && (profile != "kindle" || asset.MimeType == "image/jpeg")
		// The library reads the whole asset into memory for pixel and
		// progressive JPEG checks. Size, path, and name checks still run.
		switch {
		case !needsScan:
			asset.Open = nil
		case asset.Size > maxProfileImageBytes || asset.Size > maxProfileScanBytes-scanned:
			asset.Open = nil
			add("imageUnchecked", "warning", href)
		default:
			scanned += asset.Size
		}
		check(href, validator.ValidateAsset(href, &asset))
	}
	return report, ctx.Err()
}

func profileFindingCode(err error) string {
	if _, ok := errors.AsType[*epub.ImageFileSizeTooLargeError](err); ok {
		return "imageSize"
	}
	if _, ok := errors.AsType[*epub.ImagePixelCountExceededError](err); ok {
		return "imagePixels"
	}
	if _, ok := errors.AsType[*epub.ProgressiveJPEGNotAllowedError](err); ok {
		return "progressiveJPEG"
	}

	// The installed library also returns plain English errors and warnings.
	message := err.Error()
	switch {
	case strings.HasPrefix(message, "asset path "):
		return "assetPath"
	case strings.HasPrefix(message, "image path "):
		return "imageName"
	case strings.HasPrefix(message, "XHTML file "):
		return "xhtmlSize"
	case strings.Contains(message, "is a progressive JPEG"):
		return "progressiveJPEG"
	case strings.Contains(message, "exceeds Kindle"):
		return "imageSize"
	default:
		return "other"
	}
}
