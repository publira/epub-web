// Package finding classifies what the EPUB library reports about a publication.
package finding

import (
	"errors"
	"strings"

	"github.com/publira/epub"
)

// Code identifies a library finding independently of its English message.
type Code string

const (
	Other Code = "other"

	// Codes for validation profile findings.
	AssetPath       Code = "assetPath"
	ImageName       Code = "imageName"
	ImagePixels     Code = "imagePixels"
	ImageSize       Code = "imageSize"
	ProgressiveJPEG Code = "progressiveJPEG"
	XHTMLSize       Code = "xhtmlSize"

	// Codes for decode warnings.
	DuplicateManifest Code = "duplicateManifest"
	Navigation        Code = "navigation"
	UndeclaredFile    Code = "undeclaredFile"
)

// FromValidation classifies an error returned by a profile validator.
//
// The library has no type or code for some of its findings, so this and
// FromDecodeWarning are the only places that may match its message text. The
// tests produce each message with the library itself, so a release that rewords
// one fails CI. Replace the matching once the library exposes typed findings.
func FromValidation(err error) Code {
	if _, ok := errors.AsType[*epub.ImageFileSizeTooLargeError](err); ok {
		return ImageSize
	}
	if _, ok := errors.AsType[*epub.ImagePixelCountExceededError](err); ok {
		return ImagePixels
	}
	if _, ok := errors.AsType[*epub.ProgressiveJPEGNotAllowedError](err); ok {
		return ProgressiveJPEG
	}

	message := err.Error()
	switch {
	case strings.HasPrefix(message, "asset path "):
		return AssetPath
	case strings.HasPrefix(message, "image path "):
		return ImageName
	case strings.HasPrefix(message, "XHTML file "):
		return XHTMLSize
	case strings.Contains(message, "is a progressive JPEG"):
		return ProgressiveJPEG
	case strings.Contains(message, "exceeds Kindle"):
		return ImageSize
	default:
		return Other
	}
}

// FromDecodeWarning classifies an entry of [epub.Document.Warnings].
func FromDecodeWarning(warning string) Code {
	switch {
	case strings.HasPrefix(warning, "duplicate manifest"):
		return DuplicateManifest
	case strings.HasPrefix(warning, "archive file "):
		return UndeclaredFile
	case strings.HasPrefix(warning, "could not read table of contents"):
		return Navigation
	default:
		return Other
	}
}
