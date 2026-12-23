package publication

import (
	"errors"
	"slices"
	"strings"

	"golang.org/x/text/language"
)

const maxLanguageBytes = 255

var ErrLanguage = errors.New("invalid or unsupported publication language")

// ValidateLanguage accepts a well-formed BCP 47 tag that one of the supported
// languages covers. As in RFC 4647 basic filtering, "en" also covers "en-US",
// so a book extracted with a regional tag keeps it when it is rebuilt.
func ValidateLanguage(tag string, supported []string) error {
	// language.Parse also reads underscores, which dc:language does not allow.
	if len(tag) > maxLanguageBytes || strings.Contains(tag, "_") {
		return ErrLanguage
	}
	if _, err := language.Parse(tag); err != nil {
		// A ValueError reports a well-formed tag with an unregistered subtag.
		if _, ok := errors.AsType[language.ValueError](err); !ok {
			return ErrLanguage
		}
	}
	lower := strings.ToLower(tag)
	if !slices.ContainsFunc(supported, func(s string) bool {
		s = strings.ToLower(s)
		return lower == s || strings.HasPrefix(lower, s+"-")
	}) {
		return ErrLanguage
	}
	return nil
}
