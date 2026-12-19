// Package config reads the EPUB_WEB_* environment variables that bound the
// API. Every getter reads the environment on each call and falls back to its
// default on a missing or malformed value; 0 means unlimited where a knob
// allows it.
//
// lib/config.ts reads the same variables for the UI, and both run the cases in
// testdata/cases.json, so the two stay in step.
package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultMaxUploadSizeMB           = int64(64)
	DefaultMaxPages                  = 100
	DefaultMaxAssetBytes             = int64(16 * 1024 * 1024)
	DefaultMaxImagePixels            = int64(4_000_000)
	DefaultMaxImageLongEdge          = int64(2048)
	DefaultWorkers                   = 2
	DefaultMaxConversions            = int64(2)
	DefaultMaxConversionScratchBytes = int64(512 << 20)
	DefaultRequestTimeout            = 60 * time.Second
)

// DefaultSupportedLanguages are the EPUB metadata languages offered when
// EPUB_WEB_SUPPORTED_LANGUAGES is unset.
var DefaultSupportedLanguages = []string{"ja", "en"}

// nonNegativeInt64 parses a base-10 integer that is 0 or more, or reports
// false.
func nonNegativeInt64(value string) (int64, bool) {
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n < 0 {
		return 0, false
	}

	return n, true
}

// MaxUploadSize is the largest request body in bytes, from
// EPUB_WEB_MAX_UPLOAD_SIZE in MiB. 0 means unlimited.
func MaxUploadSize() int64 {
	size, ok := nonNegativeInt64(os.Getenv("EPUB_WEB_MAX_UPLOAD_SIZE"))
	if !ok {
		size = DefaultMaxUploadSizeMB
	}

	return size * 1024 * 1024
}

// MaxPages is the most images a build takes or an extraction returns. 0 means
// unlimited.
func MaxPages() int {
	count, err := strconv.Atoi(os.Getenv("EPUB_WEB_MAX_PAGES"))
	if err != nil || count < 0 {
		return DefaultMaxPages
	}

	return count
}

// MaxAssetBytes is the largest single image in bytes. 0 means unlimited.
func MaxAssetBytes() int64 {
	bytes, ok := nonNegativeInt64(os.Getenv("EPUB_WEB_MAX_ASSET_BYTES"))
	if !ok {
		return DefaultMaxAssetBytes
	}

	return bytes
}

// MaxImagePixels is the largest width × height of an image. 0 means
// unlimited.
func MaxImagePixels() int64 {
	pixels, ok := nonNegativeInt64(os.Getenv("EPUB_WEB_MAX_IMAGE_PIXELS"))
	if !ok {
		return DefaultMaxImagePixels
	}

	return pixels
}

// MaxImageLongEdge is the longest edge of an image in pixels. 0 means
// unlimited.
func MaxImageLongEdge() int64 {
	px, ok := nonNegativeInt64(os.Getenv("EPUB_WEB_MAX_IMAGE_LONG_EDGE"))
	if !ok {
		return DefaultMaxImageLongEdge
	}

	return px
}

// MaxConversions is the number of conversions that can run at once per
// process. 0 means unlimited.
func MaxConversions() int64 {
	count, ok := nonNegativeInt64(os.Getenv("EPUB_WEB_MAX_CONVERSIONS"))
	if !ok {
		return DefaultMaxConversions
	}
	return count
}

// MaxConversionScratchBytes is the largest temporary file a conversion may
// use for downloaded inputs, generated images, or archives. 0 means unlimited.
func MaxConversionScratchBytes() int64 {
	size, ok := nonNegativeInt64(os.Getenv("EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES"))
	if !ok {
		return DefaultMaxConversionScratchBytes
	}
	return size
}

// RequestTimeout bounds an API request, as a Go duration such as "60s". 0
// means unlimited.
func RequestTimeout() time.Duration {
	timeout, err := time.ParseDuration(os.Getenv("EPUB_WEB_REQUEST_TIMEOUT"))
	if err != nil || timeout < 0 {
		return DefaultRequestTimeout
	}

	return timeout
}

// Workers is how many images are processed at once, 1 or more.
func Workers() int {
	workers, err := strconv.Atoi(os.Getenv("EPUB_WEB_WORKERS"))
	if err != nil || workers <= 0 {
		return DefaultWorkers
	}

	return workers
}

// SupportedLanguages are the EPUB metadata languages, from the
// comma-separated EPUB_WEB_SUPPORTED_LANGUAGES. The first is the default.
func SupportedLanguages() []string {
	var langs []string
	for s := range strings.SplitSeq(os.Getenv("EPUB_WEB_SUPPORTED_LANGUAGES"), ",") {
		if trimmed := strings.TrimSpace(s); trimmed != "" {
			langs = append(langs, trimmed)
		}
	}
	if len(langs) == 0 {
		return DefaultSupportedLanguages
	}

	return langs
}
