package api

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"io/fs"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"uuid"

	"github.com/publira/epub-web/internal/cbz"
	"github.com/publira/epub-web/internal/upload"
)

func assertCBZ(t *testing.T, data []byte, names []string, contents [][]byte) {
	t.Helper()
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if len(archive.File) != len(names) {
		t.Fatalf("CBZ contains %d files, want %d", len(archive.File), len(names))
	}
	for i, file := range archive.File {
		content, err := fs.ReadFile(archive, file.Name)
		if err != nil || file.Name != names[i] || !bytes.Equal(content, contents[i]) {
			t.Errorf("page %d is %q, want %q with its original bytes: %v", i, file.Name, names[i], err)
		}
	}
}

func testJPEG(t *testing.T) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := jpeg.Encode(&out, image.NewGray(image.Rect(0, 0, 3, 4)), nil); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestMultipartBuildReturnsCBZ(t *testing.T) {
	images := [][]byte{testJPEG(t), testPNGWithSize(t, 2, 3)}
	send := func(fields map[string]string) *httptest.ResponseRecorder {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		for name, value := range fields {
			if err := form.WriteField(name, value); err != nil {
				t.Fatal(err)
			}
		}
		for _, data := range images {
			part, err := form.CreateFormFile("images", "page.bin")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := part.Write(data); err != nil {
				t.Fatal(err)
			}
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		Build.ServeHTTP(rec, conversionRequest(t, "/api/build", form.FormDataContentType(), &body))
		return rec
	}

	rec := send(map[string]string{"output_format": "cbz", "title": "漫画"})
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != cbz.MIMEType ||
		!strings.Contains(rec.Header().Get("Content-Disposition"), url.PathEscape("漫画.cbz")) {
		t.Fatalf("unexpected response %d %v", rec.Code, rec.Header())
	}
	assertCBZ(t, rec.Body.Bytes(), []string{"001.jpg", "002.png"}, images)

	for code, fields := range map[string]map[string]string{
		"invalid_output_format": {"output_format": "cbr"},
		"invalid_profile":       {"output_format": "cbz", "profile": "kindle"},
	} {
		if rec := send(fields); rec.Code != http.StatusBadRequest || decodeErrorResponse(t, rec).Code != code {
			t.Errorf("%v: response = %d %s", fields, rec.Code, rec.Body)
		}
	}
}

func TestObjectBuildStoresCBZ(t *testing.T) {
	bucket, cookie := conversionFixture(t, false)
	images := [][]byte{testPNG(t), testJPEG(t)}
	req := conversionRequest(t, "/api/build", "application/json", nil)
	req.AddCookie(cookie)
	project, ids, _ := confirmConversionInputs(t, req, bucket, upload.Build, []string{"b.png", "a.jpg"}, images)
	payload, err := json.Marshal(map[string]any{
		"project": project, "assets": []uuid.UUID{ids[1], ids[0]}, "title": "comic", "output_format": "cbz",
	})
	if err != nil {
		t.Fatal(err)
	}
	req = conversionRequest(t, "/api/build", "application/json", bytes.NewReader(payload))
	req.AddCookie(cookie)
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, req)
	var result struct {
		extractDownload
		Size int
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("response = %d %s: %v", rec.Code, rec.Body, err)
	}
	data := bucket.object(t, result.URL)
	if result.Filename != "comic.cbz" || result.Size != len(data) || bucket.contentType(t, result.URL) != cbz.MIMEType {
		t.Errorf("unexpected result %+v of type %q", result, bucket.contentType(t, result.URL))
	}
	assertCBZ(t, data, []string{"001.jpg", "002.png"}, [][]byte{images[1], images[0]})
}

func TestExtractSelectionStoresCBZ(t *testing.T) {
	// The manifest and the paths of the EPUB declare other types than the
	// images have.
	images := [][]byte{testJPEG(t), testPNGWithSize(t, 2, 3), testPNGWithSize(t, 4, 5)}
	epub := buildTestEPUBDeclaring(t, []string{"image/png", "image/jpeg", "image/png"}, images)
	bucket, cookie := conversionFixture(t, false)
	req := conversionRequest(t, "/api/extract", "application/json", nil)
	req.AddCookie(cookie)
	project, ids, _ := confirmConversionInputs(t, req, bucket, upload.Extract, []string{"comic.epub"}, [][]byte{epub})
	send := func(handler http.Handler, path string, request map[string]any) *httptest.ResponseRecorder {
		t.Helper()
		request["project"] = project
		payload, err := json.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		req := conversionRequest(t, path, "application/json", bytes.NewReader(payload))
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	rec := send(Extract, "/api/extract", map[string]any{"assets": ids})
	var extraction struct{ Images []extractImage }
	if err := json.Unmarshal(rec.Body.Bytes(), &extraction); err != nil || len(extraction.Images) != 3 {
		t.Fatalf("extraction response = %d %s: %v", rec.Code, rec.Body, err)
	}

	selected := []uuid.UUID{extraction.Images[0].ID, extraction.Images[2].ID}
	for _, tc := range []struct {
		title, format, filename, contentType string
	}{
		{"", "cbz", "selected-images.cbz", cbz.MIMEType},
		{"comic", "cbz", "comic.cbz", cbz.MIMEType},
		{"", "", "selected-images.zip", "application/zip"},
	} {
		request := map[string]any{"assets": selected}
		if tc.format != "" {
			request["format"], request["title"] = tc.format, tc.title
		}
		rec := send(ExtractSelection, "/api/v1/uploads/download", request)
		var result extractDownload
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("selection response = %d %s: %v", rec.Code, rec.Body, err)
		}
		if contentType := bucket.contentType(t, result.URL); result.Filename != tc.filename || contentType != tc.contentType {
			t.Errorf("got %q of type %q, want %q of type %q", result.Filename, contentType, tc.filename, tc.contentType)
		}
		if tc.format == "cbz" {
			assertCBZ(t, bucket.object(t, result.URL), []string{"001.jpg", "002.png"}, [][]byte{images[0], images[2]})
		}
	}

	rec = send(ExtractSelection, "/api/v1/uploads/download", map[string]any{"assets": selected, "format": "cbr"})
	if rec.Code != http.StatusBadRequest || decodeErrorResponse(t, rec).Code != "invalid_upload_request" {
		t.Errorf("unknown format response = %d %s", rec.Code, rec.Body)
	}
}
