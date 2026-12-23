package publication

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateLanguage(t *testing.T) {
	supported := []string{"ja", "en", "zh-Hant", "xx"}
	for _, tag := range []string{"ja", "en", "EN", "en-US", "ja-Latn-hepburn", "zh-Hant", "zh-hant-TW", "xx"} {
		if err := ValidateLanguage(tag, supported); err != nil {
			t.Errorf("rejected %q: %v", tag, err)
		}
	}
	for _, tag := range []string{
		"", "fr", "eng", "zh", "zh-Hans", // not covered by a supported language
		"xx yy", "en US", "en_US", "en-", "en-a", "en-??", "en-abcdefghi", "en\x00", // malformed
		"en-x" + strings.Repeat("-abcdefgh", 30),
	} {
		if err := ValidateLanguage(tag, supported); !errors.Is(err, ErrLanguage) {
			t.Errorf("ValidateLanguage(%q) = %v, want ErrLanguage", tag, err)
		}
	}
	if err := ValidateLanguage("en_US", []string{"en_US"}); !errors.Is(err, ErrLanguage) {
		t.Errorf("a malformed supported language made its tag valid: %v", err)
	}
}
