package api

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/publira/epub"
	"github.com/publira/epub-web/internal/upload"
)

func TestObjectConversionRejectsForeignOrigin(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "https://books.example/api/build", strings.NewReader(`{}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	req.Header.Set("Origin", "https://foreign.example")
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-origin conversion returned %d", rec.Code)
	}
}

type conversionBucket struct {
	mu      sync.Mutex
	objects map[string][]byte
	types   map[string]string
	failZIP bool
}

func (b *conversionBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	data, exists := b.objects[r.URL.Path]
	tag := fmt.Sprintf(`"%x"`, sha256.Sum256(data))
	if match := r.Header.Get("If-Match"); match != "" && (!exists || match != tag) {
		w.WriteHeader(http.StatusPreconditionFailed)
		return
	}
	switch r.Method {
	case http.MethodHead, http.MethodGet:
		if !exists {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("ETag", tag)
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		if r.Method == http.MethodGet {
			_, _ = w.Write(data)
		}
	case http.MethodPut:
		if exists && r.Header.Get("If-None-Match") == "*" {
			w.WriteHeader(http.StatusPreconditionFailed)
			return
		}
		if b.failZIP && r.Header.Get("Content-Type") == "application/zip" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		b.objects[r.URL.Path] = body
		b.types[r.URL.Path] = r.Header.Get("Content-Type")
		w.Header().Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(body)))
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (b *conversionBucket) object(t *testing.T, rawURL string) []byte {
	t.Helper()
	u, err := url.ParseRequestURI(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.objects[u.Path]
}

func conversionFixture(t *testing.T, failZIP bool) (*conversionBucket, *http.Cookie) {
	t.Helper()
	bucket := &conversionBucket{objects: make(map[string][]byte), types: make(map[string]string), failZIP: failZIP}
	server := httptest.NewServer(bucket)
	t.Cleanup(server.Close)
	t.Setenv("EPUB_WEB_GCS_BUCKET", "")
	t.Setenv("EPUB_WEB_S3_BUCKET", "conversion-test")
	t.Setenv("EPUB_WEB_S3_ENDPOINT", server.URL)
	t.Setenv("EPUB_WEB_S3_REGION", "us-east-1")
	t.Setenv("EPUB_WEB_S3_ACCESS_KEY_ID", "test-key")
	t.Setenv("EPUB_WEB_S3_SECRET_ACCESS_KEY", "test-secret")
	t.Setenv("EPUB_WEB_S3_PATH_STYLE", "true")
	t.Setenv("EPUB_WEB_UPLOAD_SESSION_SECRET", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")

	rec := httptest.NewRecorder()
	upload.SetCookie(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	resp := rec.Result()
	defer func() { _ = resp.Body.Close() }()
	cookies := resp.Cookies()
	if len(cookies) != 1 {
		t.Fatal("expected an upload session cookie")
	}
	return bucket, cookies[0]
}

func confirmConversionInputs(t *testing.T, req *http.Request, bucket *conversionBucket, mode upload.Mode, names []string, contents [][]byte) (uuid.UUID, []uuid.UUID, []string) {
	t.Helper()
	service, err := uploadService(req)
	if err != nil {
		t.Fatal(err)
	}
	project := uuid.New()
	files := make([]upload.File, len(names))
	ids, paths := make([]uuid.UUID, len(files)), make([]string, len(files))
	for i, name := range names {
		ids[i] = uuid.New()
		files[i] = upload.File{ID: ids[i], Name: name, Size: int64(len(contents[i]))}
	}
	grants, err := service.Sign(t.Context(), project, mode, files)
	if err != nil {
		t.Fatal(err)
	}
	for i, grant := range grants {
		u, err := url.Parse(grant.URL)
		if err != nil {
			t.Fatal(err)
		}
		paths[i] = u.Path
		bucket.mu.Lock()
		bucket.objects[u.Path] = contents[i]
		bucket.mu.Unlock()
	}
	if _, err := service.Confirm(t.Context(), project, ids); err != nil {
		t.Fatal(err)
	}
	return project, ids, paths
}

func TestWithObjectInputsCopiesOrderedSectionsAndReleasesLease(t *testing.T) {
	bucket, cookie := conversionFixture(t, false)
	temp := t.TempDir()
	t.Setenv("TMPDIR", temp)
	t.Setenv("TMP", temp)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/build", nil)
	req.AddCookie(cookie)
	project, ids, paths := confirmConversionInputs(t, req, bucket, upload.Build,
		[]string{"first.png", "second.png"}, [][]byte{[]byte("first"), []byte("second")})
	begin := func(s upload.Service) (upload.Conversion, error) {
		return s.Begin(t.Context(), project, []uuid.UUID{ids[1], ids[0]}, upload.Build)
	}
	assertTempEmpty := func() {
		t.Helper()
		entries, err := os.ReadDir(temp)
		if err != nil || len(entries) != 0 {
			t.Fatalf("conversion left temporary inputs behind: %v, %v", entries, err)
		}
	}

	bucket.mu.Lock()
	bucket.objects[paths[0]] = []byte("changed")
	bucket.mu.Unlock()
	failed := httptest.NewRecorder()
	withObjectInputs(failed, req, begin, func(upload.Conversion, []objectInput) {
		t.Error("conversion consumed inputs after a failed download")
	})
	if failed.Code != http.StatusConflict || decodeErrorResponse(t, failed).Code != "upload_incomplete" {
		t.Fatalf("failed copy response = %d %s", failed.Code, failed.Body.String())
	}
	assertTempEmpty()

	bucket.mu.Lock()
	bucket.objects[paths[0]] = []byte("first")
	bucket.mu.Unlock()
	retry := httptest.NewRecorder()
	withObjectInputs(retry, req, begin, func(_ upload.Conversion, inputs []objectInput) {
		if len(inputs) != 2 {
			t.Fatalf("got %d input sections, want 2", len(inputs))
		}
		for i, want := range []string{"second", "first"} {
			data, err := io.ReadAll(inputs[i].reader)
			if err != nil || string(data) != want || inputs[i].info.Name != want+".png" {
				t.Fatalf("section %d: %q, %q, %v", i, inputs[i].info.Name, data, err)
			}
		}
		retry.WriteHeader(http.StatusNoContent)
	})
	if retry.Code != http.StatusNoContent {
		t.Fatalf("conversion retry response = %d %s", retry.Code, retry.Body.String())
	}
	assertTempEmpty()
}

func TestObjectExtractionPublishesImagesAndZIP(t *testing.T) {
	originals := [][]byte{testPNGWithSize(t, 2, 3), testPNGWithSize(t, 4, 5)}
	epub := buildTestEPUBWithImages(t, originals)
	for _, failZIP := range []bool{false, true} {
		name := "complete extraction"
		if failZIP {
			name = "ZIP write fails"
		}
		t.Run(name, func(t *testing.T) {
			bucket, cookie := conversionFixture(t, failZIP)
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/extract", nil)
			req.AddCookie(cookie)
			project, ids, _ := confirmConversionInputs(t, req, bucket, upload.Extract,
				[]string{"comic.epub"}, [][]byte{epub})
			payload, err := json.Marshal(uploadRefs{Project: project, Assets: ids})
			if err != nil {
				t.Fatal(err)
			}
			req = httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/extract", bytes.NewReader(payload))
			req.AddCookie(cookie)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			rec := httptest.NewRecorder()
			Extract.ServeHTTP(rec, req)
			if failZIP {
				if rec.Code != http.StatusServiceUnavailable || decodeErrorResponse(t, rec).Code != "upload_unavailable" {
					t.Fatalf("ZIP write failure response = %d %s", rec.Code, rec.Body.String())
				}
				service, err := uploadService(req)
				if err != nil {
					t.Fatal(err)
				}
				var written []uuid.UUID
				bucket.mu.Lock()
				for path := range bucket.objects {
					if strings.Contains(path, "/outputs/") {
						written = append(written, uuid.MustParse(path[strings.LastIndexByte(path, '/')+1:]))
					}
				}
				bucket.mu.Unlock()
				if len(written) != len(originals) {
					t.Fatalf("ZIP failure left %d written images, want %d", len(written), len(originals))
				}
				for _, id := range written {
					if _, err := service.ExtractDownload(t.Context(), project, id); !errors.Is(err, upload.ErrMissing) {
						t.Fatalf("image was published before ZIP completed: %v", err)
					}
				}
				return
			}
			var result struct {
				extractDownload
				Project uuid.UUID
				Archive uuid.UUID
				Images  []extractImage
				Title   string
			}
			if rec.Code != http.StatusOK {
				t.Fatalf("extraction response = %d %s", rec.Code, rec.Body.String())
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if result.Project != project || result.Archive == uuid.Nil || len(result.Images) != len(originals) ||
				result.Filename != "comic.zip" || result.Title != "test" {
				t.Fatalf("unexpected extraction result: %+v", result)
			}

			download := func(id uuid.UUID) []byte {
				t.Helper()
				query := url.Values{"project": {project.String()}, "asset": {id.String()}}
				req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/uploads/download?"+query.Encode(), nil)
				req.AddCookie(cookie)
				response := httptest.NewRecorder()
				ExtractDownload.ServeHTTP(response, req)
				if response.Code != http.StatusTemporaryRedirect {
					t.Fatalf("download response = %d %s", response.Code, response.Body.String())
				}
				return bucket.object(t, response.Header().Get("Location"))
			}
			for i, image := range result.Images {
				if image.MimeType != "image/png" || image.Size != int64(len(originals[i])) ||
					!bytes.Equal(download(image.ID), originals[i]) {
					t.Fatalf("extracted image %d does not match its source", i)
				}
			}
			archive := bucket.object(t, result.URL)
			if !bytes.Equal(archive, download(result.Archive)) {
				t.Fatal("extraction result and archive download point to different content")
			}
			zr, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
			if err != nil {
				t.Fatal(err)
			}
			if len(zr.File) != len(originals) {
				t.Fatalf("ZIP contains %d files, want %d", len(zr.File), len(originals))
			}
			for i, entry := range zr.File {
				content, err := fs.ReadFile(zr, entry.Name)
				if err != nil || !bytes.Equal(content, originals[i]) {
					t.Fatalf("ZIP entry %q does not match image %d: %v", entry.Name, i, err)
				}
			}
		})
	}
}

// buildTestEPUBDeclaring stores each image under the media type the manifest
// declares for it, whatever its content is.
func buildTestEPUBDeclaring(t *testing.T, declared []string, contents [][]byte) []byte {
	t.Helper()
	doc := &epub.Document{Metadata: epub.Metadata{Title: "test"}, Direction: "rtl"}
	placeholder := testPNG(t)
	for i, content := range contents {
		_, asset, err := doc.AddPageWithAsset(bytes.NewReader(placeholder), int64(len(placeholder)), "right")
		if err != nil {
			t.Fatalf("failed to add page asset %d: %v", i, err)
		}
		asset.MimeType = declared[i]
		asset.Size = uint64(len(content))
		asset.Open = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(content)), nil }
	}
	var encoded bytes.Buffer
	if err := epub.Encode(&encoded, doc); err != nil {
		t.Fatalf("failed to encode test epub: %v", err)
	}
	return encoded.Bytes()
}

func TestObjectExtractionStoresImagesAsTheirContentType(t *testing.T) {
	pngData := testPNGWithSize(t, 2, 3)
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>alert(1)</script></svg>`)
	html := []byte(`<!DOCTYPE html><script>alert(1)</script>`)
	tests := []struct {
		name      string
		declared  []string
		contents  [][]byte
		unlimited bool
		wantError bool
	}{
		{"declared types are ignored", []string{"image/svg+xml", "image/html"}, [][]byte{pngData, pngData}, false, false},
		{"declared types are ignored without limits", []string{"image/svg+xml", "image/html"}, [][]byte{pngData, pngData}, true, false},
		{"SVG is rejected", []string{"image/png", "image/svg+xml"}, [][]byte{pngData, svg}, false, true},
		{"SVG is rejected without limits", []string{"image/png", "image/svg+xml"}, [][]byte{pngData, svg}, true, true},
		{"HTML is rejected without limits", []string{"image/png", "image/png"}, [][]byte{pngData, html}, true, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if tc.unlimited {
				t.Setenv("EPUB_WEB_MAX_IMAGE_PIXELS", "0")
				t.Setenv("EPUB_WEB_MAX_IMAGE_LONG_EDGE", "0")
			}
			bucket, cookie := conversionFixture(t, false)
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/extract", nil)
			req.AddCookie(cookie)
			project, ids, _ := confirmConversionInputs(t, req, bucket, upload.Extract,
				[]string{"comic.epub"}, [][]byte{buildTestEPUBDeclaring(t, tc.declared, tc.contents)})
			payload, err := json.Marshal(uploadRefs{Project: project, Assets: ids})
			if err != nil {
				t.Fatal(err)
			}
			req = httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/extract", bytes.NewReader(payload))
			req.AddCookie(cookie)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Sec-Fetch-Site", "same-origin")
			rec := httptest.NewRecorder()
			Extract.ServeHTTP(rec, req)

			bucket.mu.Lock()
			outputs := make(map[string]string)
			for path, contentType := range bucket.types {
				if strings.Contains(path, "/outputs/") {
					outputs[path] = contentType
				}
			}
			bucket.mu.Unlock()
			if tc.wantError {
				if rec.Code != http.StatusBadRequest || decodeErrorResponse(t, rec).Code != "invalid_image" {
					t.Fatalf("extraction response = %d %s", rec.Code, rec.Body.String())
				}
				if len(outputs) != 0 {
					t.Fatalf("rejected extraction stored %v", outputs)
				}
				return
			}
			if rec.Code != http.StatusOK {
				t.Fatalf("extraction response = %d %s", rec.Code, rec.Body.String())
			}
			var result struct{ Images []extractImage }
			if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			for i, image := range result.Images {
				if image.MimeType != "image/png" {
					t.Fatalf("image %d is reported as %q", i, image.MimeType)
				}
			}
			images := 0
			for path, contentType := range outputs {
				if contentType == "application/zip" {
					continue
				}
				images++
				if contentType != "image/png" {
					t.Fatalf("%s is stored as %q", path, contentType)
				}
			}
			if images != len(tc.contents) {
				t.Fatalf("stored %d images, want %d", images, len(tc.contents))
			}
		})
	}
}
