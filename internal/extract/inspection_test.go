package extract

import (
	"archive/zip"
	"bytes"
	"slices"
	"strings"
	"testing"

	"github.com/publira/epub"
)

func TestInspectFixedLayout(t *testing.T) {
	for _, mixed := range []bool{false, true} {
		name := "uniform with a cover"
		if mixed {
			name = "mixed viewports with a mismatched image"
		}
		t.Run(name, func(t *testing.T) {
			doc := &epub.Document{
				Metadata: epub.Metadata{Title: "検査用", Language: "ja", Identifier: "urn:test:inspection"},
				Layout:   epub.LayoutPrePaginated, Direction: "rtl",
			}
			portrait := testPNGWithSize(t, 40, 60)
			if !mixed {
				if _, _, err := doc.SetCover(bytes.NewReader(portrait), int64(len(portrait))); err != nil {
					t.Fatal(err)
				}
			}
			for i := range 2 {
				width, height := 40, 60
				if mixed && i == 1 {
					width, height = 60, 40
				}
				if _, _, err := doc.AddPageWithAssetViewport(bytes.NewReader(portrait), int64(len(portrait)), width, height, "none"); err != nil {
					t.Fatal(err)
				}
			}
			var data bytes.Buffer
			if err := epub.Encode(&data, doc); err != nil {
				t.Fatal(err)
			}

			report, err := Inspect(t.Context(), bytes.NewReader(data.Bytes()))
			if err != nil {
				t.Fatal(err)
			}
			summary := report.Summary
			if report.Version != "3.0" || summary == nil || summary.Layout != "pre-paginated" ||
				summary.Direction != "rtl" || summary.Title != "検査用" || summary.Language != "ja" ||
				summary.SpineCount != len(doc.Pages) || summary.ImageCount != len(doc.Pages) ||
				summary.SpineImageCount == nil || *summary.SpineImageCount != len(doc.Pages) {
				t.Fatalf("unexpected report: %+v %+v", report, summary)
			}
			if summary.Images[0].Format != "png" || *summary.Images[0].Dimensions != (Viewport{40, 60}) {
				t.Fatalf("unexpected image details: %+v", summary.Images)
			}
			if !mixed {
				if len(report.Findings) != 0 || summary.Cover == "" || !slices.Equal(summary.Viewports, []InspectionViewport{{Viewport{40, 60}, 3}}) {
					t.Fatalf("unexpected uniform report: %+v %+v", report, summary)
				}
				return
			}
			if len(summary.Viewports) != 2 {
				t.Fatalf("unexpected mixed summary: %+v", summary)
			}
			for _, code := range []string{"mixedViewports", "aspectMismatch"} {
				if !slices.ContainsFunc(report.Findings, func(f Finding) bool {
					return f.Code == code && f.Severity == "warning" && (code != "aspectMismatch" || f.Page == 2)
				}) {
					t.Errorf("missing warning %q in %+v", code, report.Findings)
				}
			}
		})
	}
}

func TestInspectMalformedArchive(t *testing.T) {
	report, err := Inspect(t.Context(), strings.NewReader("not an EPUB"))
	if err != nil || report.Summary != nil || !slices.Equal(report.Findings, []Finding{
		{Code: "archive", Severity: "error"},
		{Code: "checksUnavailable", Severity: "info"},
	}) {
		t.Fatalf("report = %+v, error = %v", report, err)
	}
}

func TestInspectNavigationProfileAndExternalManifestItem(t *testing.T) {
	opf := `<package version="3.0" unique-identifier="book">
		<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
			<dc:identifier id="book">urn:test:navigation</dc:identifier>
			<dc:title>Book</dc:title><dc:language>en</dc:language>
		</metadata>
		<manifest><item id="page" href="page.xhtml" media-type="application/xhtml+xml"/></manifest>
		<spine><itemref idref="page"/></spine>
	</package>`
	page := "<html><body>" + strings.Repeat(" ", 256<<10) + "</body></html>"
	for _, tc := range []struct {
		name     string
		opf      string
		want     string
		severity string
	}{
		{"Kindle XHTML check", opf, "kindleXHTMLSize", "warning"},
		{"missing cover", opf, "missingCover", "warning"},
		{"external resource is skipped", strings.Replace(opf, `href="page.xhtml"`, `href="https://example.invalid/page.xhtml"`, 1), "externalManifestItem", "warning"},
		{"unknown spine item", strings.Replace(opf, `idref="page"`, `idref="missing"`, 1), "spine", "error"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var data bytes.Buffer
			zw := zip.NewWriter(&data)
			for _, entry := range []struct{ name, body string }{
				{"mimetype", "application/epub+zip"},
				{"META-INF/container.xml", `<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>`},
				{"book.opf", tc.opf},
				{"page.xhtml", page},
			} {
				out, err := zw.CreateHeader(&zip.FileHeader{Name: entry.name, Method: zip.Store})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := out.Write([]byte(entry.body)); err != nil {
					t.Fatal(err)
				}
			}
			if err := zw.Close(); err != nil {
				t.Fatal(err)
			}
			report, err := Inspect(t.Context(), bytes.NewReader(data.Bytes()))
			if err != nil || !slices.ContainsFunc(report.Findings, func(f Finding) bool {
				return f.Code == tc.want && f.Severity == tc.severity
			}) {
				t.Fatalf("expected %q, report = %+v, error = %v", tc.want, report, err)
			}
		})
	}
}

func TestInspectionCapsFindings(t *testing.T) {
	report := &Inspection{}
	for range maxInspectionDetails + 2 {
		report.add("imageHeader", "warning", strings.Repeat("画像", 200), 0)
	}
	if len(report.Findings) != maxInspectionDetails || report.OmittedFindings != 2 ||
		len(report.Findings[0].Location) > 256 || !strings.HasSuffix(report.Findings[0].Location, "…") {
		t.Fatal("finding details exceeded the report limits")
	}
}
