package publication

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/publira/epub"
)

func TestMetadataRoundTrip(t *testing.T) {
	src := epub.Metadata{
		Title: "作品", Language: "zh-Hant", Identifier: "urn:isbn:123", TitleFileAs: "さくひん",
		Creators:   []epub.Creator{{Name: "作者", FileAs: "さくしゃ"}, {Name: "Béatrice"}},
		Publishers: []string{"出版", "Éditions"}, Descriptions: []string{"一行目\n二行目", "第二"},
		Contributors: []string{"翻訳者"}, Subjects: []string{"漫画"}, Rights: []string{"© 2026"},
		PublicationDate: "2026-12", RenditionSpread: "both", RenditionOrientation: "portrait",
	}
	info, omitted := FromEPUB(src)
	if omitted || info.Validate() != nil {
		t.Fatalf("metadata was lost: %+v", info)
	}
	data, err := json.Marshal(info)
	if err != nil {
		t.Fatal(err)
	}
	var decoded Metadata
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if got := decoded.EPUB(src.Title, src.Language, nil); !reflect.DeepEqual(got, src) {
		t.Fatalf("metadata = %+v, want %+v", got, src)
	}
}

func TestMetadataBoundsAndAbsentFields(t *testing.T) {
	excessive := strings.Repeat("書", 4096)
	small := strings.Repeat("<", 1000) // Cost after JSON escaping exceeds its UTF-8 byte length.
	got, omitted := FromEPUB(epub.Metadata{Identifier: excessive, Descriptions: []string{small, small, small, "続き"}})
	if !omitted || got.Identifier != "" || len(got.Descriptions) != 3 || got.Descriptions[2] != "続き" || got.Validate() != nil {
		t.Fatalf("unexpected extraction bounds: omitted=%t, descriptions=%d", omitted, len(got.Descriptions))
	}
	empty, omitted := FromEPUB(epub.Metadata{})
	encoded, err := json.Marshal(empty)
	if err != nil || omitted || string(encoded) != "{}" {
		t.Fatalf("empty metadata = %s (%t, %v)", encoded, omitted, err)
	}
	if err := (Metadata{Identifier: "invalid\x00"}).Validate(); err == nil {
		t.Fatal("accepted invalid XML character")
	}
}
