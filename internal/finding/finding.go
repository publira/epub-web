// Package finding classifies what the EPUB library reports about a publication.
package finding

import (
	"errors"

	"github.com/publira/epub"
)

// Code identifies a library finding.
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
func FromValidation(err error) Code {
	switch {
	case is[*epub.InvalidAssetPathError](err):
		return AssetPath
	case is[*epub.InvalidImageNameError](err):
		return ImageName
	case is[*epub.ImagePixelCountExceededError](err):
		return ImagePixels
	case is[*epub.ImageFileSizeTooLargeError](err):
		return ImageSize
	case is[*epub.ProgressiveJPEGNotAllowedError](err):
		return ProgressiveJPEG
	case is[*epub.XHTMLFileSizeTooLargeError](err):
		return XHTMLSize
	default:
		return Other
	}
}

// FromDecodeWarning classifies an entry of [epub.Document.WarningErrors].
func FromDecodeWarning(err error) Code {
	switch {
	case is[*epub.DuplicateManifestIDError](err), is[*epub.DuplicateManifestHrefError](err):
		return DuplicateManifest
	case is[*epub.UndeclaredFileError](err):
		return UndeclaredFile
	case is[*epub.UnreadableTOCError](err):
		return Navigation
	default:
		return Other
	}
}

func is[E error](err error) bool {
	_, ok := errors.AsType[E](err)
	return ok
}
