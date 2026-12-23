package api

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"uuid"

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
	// onOutput runs before an output object is stored.
	onOutput func()
}

func (b *conversionBucket) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if b.onOutput != nil && r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/outputs/") {
		b.onOutput()
	}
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

func (b *conversionBucket) contentType(t *testing.T, rawURL string) string {
	t.Helper()
	u, err := url.ParseRequestURI(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.types[u.Path]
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
	project := uuid.NewV4()
	files := make([]upload.File, len(names))
	ids, paths := make([]uuid.UUID, len(files)), make([]string, len(files))
	for i, name := range names {
		ids[i] = uuid.NewV4()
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

	t.Setenv("EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES", "10")
	overLimit := httptest.NewRecorder()
	withObjectInputs(overLimit, req, begin, func(upload.Conversion, []objectInput) {
		t.Error("conversion consumed inputs over the scratch limit")
	})
	if overLimit.Code != http.StatusRequestEntityTooLarge || decodeErrorResponse(t, overLimit).Code != "upload_quota_exceeded" {
		t.Fatalf("oversized inputs response = %d %s", overLimit.Code, overLimit.Body.String())
	}
	assertTempEmpty()

	t.Setenv("EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES", "11")
	bucket.mu.Lock()
	bucket.objects[paths[0]] = []byte("changed")
	bucket.mu.Unlock()
	failed := httptest.NewRecorder()
	withObjectInputs(failed, req, begin, func(upload.Conversion, []objectInput) {
		t.Error("conversion consumed inputs after a failed download")
	})
	if failed.Code != http.StatusNotFound || decodeErrorResponse(t, failed).Code != "upload_not_found" {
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

func TestObjectBuildOutputScratchLimit(t *testing.T) {
	bucket, cookie := conversionFixture(t, false)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/build", nil)
	req.AddCookie(cookie)
	image := testPNG(t)
	project, ids, _ := confirmConversionInputs(t, req, bucket, upload.Build, []string{"page.png"}, [][]byte{image})
	payload, err := json.Marshal(uploadRefs{Project: project, Assets: ids})
	if err != nil {
		t.Fatal(err)
	}
	buildWithLimit := func(limit string) *httptest.ResponseRecorder {
		t.Helper()
		t.Setenv("EPUB_WEB_MAX_CONVERSION_SCRATCH_BYTES", limit)
		req := conversionRequest(t, "/api/build", "application/json", bytes.NewReader(payload))
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		Build.ServeHTTP(rec, req)
		return rec
	}
	// The input fits exactly, but the generated EPUB needs more spool space.
	rejected := buildWithLimit(strconv.Itoa(len(image)))
	if rejected.Code != http.StatusRequestEntityTooLarge || decodeErrorResponse(t, rejected).Code != "upload_quota_exceeded" {
		t.Fatalf("oversized output response = %d %s", rejected.Code, rejected.Body.String())
	}
	bucket.mu.Lock()
	for path := range bucket.objects {
		if strings.Contains(path, "/outputs/") {
			t.Error("oversized EPUB was stored")
		}
	}
	bucket.mu.Unlock()

	if retry := buildWithLimit("0"); retry.Code != http.StatusOK {
		t.Fatalf("unlimited output response = %d %s", retry.Code, retry.Body.String())
	}
}

func TestObjectBuildRejectsUnauthenticatedInputWithoutPublishing(t *testing.T) {
	bucket, cookie := conversionFixture(t, false)
	t.Setenv("EPUB_WEB_STORAGE_ENCRYPTION_KEY", strings.Repeat("B", 42)+"A")
	send := func(handler http.Handler, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.AddCookie(cookie)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}
	project, asset := uuid.NewV4().String(), uuid.NewV4().String()
	signed := send(SignUploads, "/api/v1/uploads",
		`{"project":"`+project+`","mode":"build","files":[{"id":"`+asset+`","name":"page.png","size":4}]}`)
	var grants []upload.Grant
	if err := json.Unmarshal(signed.Body.Bytes(), &grants); err != nil || len(grants) != 1 || grants[0].Encryption != 1 {
		t.Fatalf("unexpected grants %s, %v", signed.Body, err)
	}
	u, err := url.Parse(grants[0].URL)
	if err != nil {
		t.Fatal(err)
	}
	bucket.mu.Lock()
	bucket.objects[u.Path] = append([]byte("EPWE\x01"), make([]byte, 4+28)...)
	bucket.mu.Unlock()
	refs := `{"project":"` + project + `","assets":["` + asset + `"]}`
	if rec := send(ConfirmUploads, "/api/v1/uploads/confirm", refs); !strings.Contains(rec.Body.String(), asset) {
		t.Fatalf("object was not confirmed: %s", rec.Body)
	}
	if rec := send(Build, "/api/build", refs); rec.Code != http.StatusConflict ||
		!strings.Contains(rec.Body.String(), "upload_decryption_failed") {
		t.Fatalf("build returned %d: %s", rec.Code, rec.Body)
	}
	bucket.mu.Lock()
	defer bucket.mu.Unlock()
	for path := range bucket.objects {
		if strings.Contains(path, "/outputs/") {
			t.Fatalf("a failed build published %s", path)
		}
	}
}

func TestCanceledObjectConversionReleasesResources(t *testing.T) {
	image := testPNGWithSize(t, 2, 3)
	for _, tc := range []struct {
		name    string
		handler http.Handler
		mode    upload.Mode
		input   []byte
		options string
	}{
		// The preset re-encodes the page, so the build has a scratch file.
		{"build", Build, upload.Build, image, `,"image_preset":"standard","image_format":"jpeg"`},
		{"extract", Extract, upload.Extract, buildTestEPUBWithImages(t, [][]byte{image, image}), ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bucket, cookie := conversionFixture(t, false)
			t.Setenv("EPUB_WEB_MAX_CONVERSIONS", "1")
			temp := t.TempDir()
			t.Setenv("TMPDIR", temp)
			session := conversionRequest(t, "/", "application/json", nil)
			session.AddCookie(cookie)
			project, ids, _ := confirmConversionInputs(t, session, bucket, tc.mode, []string{"input"}, [][]byte{tc.input})
			body := fmt.Sprintf(`{"project":%q,"assets":[%q]%s}`, project, ids[0], tc.options)
			convert := func(ctx context.Context) *httptest.ResponseRecorder {
				req := conversionRequest(t, "/", "application/json", strings.NewReader(body)).WithContext(ctx)
				req.AddCookie(cookie)
				rec := httptest.NewRecorder()
				tc.handler.ServeHTTP(rec, req)
				return rec
			}

			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var once sync.Once
			spooled := 0
			bucket.onOutput = func() {
				once.Do(func() {
					entries, _ := os.ReadDir(temp)
					spooled = len(entries)
					cancel()
				})
			}
			rec := convert(ctx)
			if rec.Code != http.StatusGatewayTimeout || decodeErrorResponse(t, rec).Code != "request_timeout" {
				t.Fatalf("canceled conversion returned %d %s", rec.Code, rec.Body)
			}
			if entries, err := os.ReadDir(temp); err != nil || spooled == 0 || len(entries) != 0 {
				t.Fatalf("%d of %d scratch files remain: %v", len(entries), spooled, err)
			}
			// A retry needs the only conversion slot and the project lease.
			if rec := convert(t.Context()); rec.Code != http.StatusOK {
				t.Fatalf("conversion after a cancellation returned %d %s", rec.Code, rec.Body)
			}
		})
	}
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
			if result.Project != project || result.Archive == uuid.Nil() || len(result.Images) != len(originals) ||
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

// blockedBody stands for a client that trickles its body: it reports the
// first read and then blocks until release is closed.
type blockedBody struct {
	started chan struct{}
	once    sync.Once
	release <-chan struct{}
}

func (b *blockedBody) Read([]byte) (int, error) {
	b.once.Do(func() { close(b.started) })
	<-b.release
	return 0, io.ErrUnexpectedEOF
}

func conversionRequest(t *testing.T, path, contentType string, body io.Reader) *http.Request {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, body)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	return req
}

func holdOnlyConversionSlot(t *testing.T) {
	t.Helper()
	t.Setenv("EPUB_WEB_MAX_CONVERSIONS", "1")
	release, ok := tryAcquireConversionSlot()
	if !ok {
		t.Fatal("could not acquire the first conversion slot")
	}
	t.Cleanup(release)
}

func TestUnlimitedConversionSlots(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_CONVERSIONS", "0")
	for range 5 {
		release, ok := tryAcquireConversionSlot()
		if !ok {
			t.Fatal("unlimited conversions were rejected")
		}
		t.Cleanup(release)
	}
}

func TestSlowBodiesDoNotHoldConversionSlots(t *testing.T) {
	t.Setenv("EPUB_WEB_MAX_CONVERSIONS", "1")
	release := make(chan struct{})
	var wg sync.WaitGroup
	t.Cleanup(func() {
		close(release)
		wg.Wait()
	})
	multipartType := newMultipartRequest(t, nil).Header.Get("Content-Type")
	for _, tc := range []struct {
		handler     http.Handler
		path        string
		contentType string
	}{
		{Build, "/api/build", "application/json"},
		{Build, "/api/build", multipartType},
		{Extract, "/api/extract", "application/json"},
		{Extract, "/api/extract", multipartType},
		{Inspect, "/api/v1/inspect", "application/json"},
		{Inspect, "/api/v1/inspect", multipartType},
		{ExtractSelection, "/api/v1/uploads/download", "application/json"},
	} {
		body := &blockedBody{started: make(chan struct{}), release: release}
		req := conversionRequest(t, tc.path, tc.contentType, body)
		rec, done := httptest.NewRecorder(), make(chan struct{})
		wg.Go(func() {
			defer close(done)
			tc.handler.ServeHTTP(rec, req)
		})
		select {
		case <-body.started:
		case <-done:
			t.Fatalf("%s %s was answered %d before its body was read", tc.contentType, tc.path, rec.Code)
		}
	}

	epub := buildTestEPUBWithImages(t, [][]byte{testPNGWithSize(t, 2, 3)})
	req := newMultipartRequest(t, epub)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	rec := httptest.NewRecorder()
	Extract.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("conversion behind slow bodies returned %d %s", rec.Code, rec.Body.String())
	}
}

func TestObjectConversionBodyReadHasDeadline(t *testing.T) {
	t.Setenv("EPUB_WEB_REQUEST_TIMEOUT", "20ms")
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	body := &blockedBody{started: make(chan struct{}), release: release}
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, conversionRequest(t, "/api/build", "application/json", body))
	if rec.Code != http.StatusGatewayTimeout || decodeErrorResponse(t, rec).Code != "request_timeout" {
		t.Fatalf("stalled body returned %d %s", rec.Code, rec.Body.String())
	}
}

func TestObjectConversionRejectsOversizedBodyBeforeSlot(t *testing.T) {
	holdOnlyConversionSlot(t)
	body := strings.NewReader(`{}` + strings.Repeat(" ", maxObjectConversionJSON))
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, conversionRequest(t, "/api/build", "application/json", body))
	if rec.Code != http.StatusBadRequest || decodeErrorResponse(t, rec).Code != "invalid_upload_request" {
		t.Fatalf("oversized body returned %d %s", rec.Code, rec.Body.String())
	}
}

func TestExhaustedConversionSlotsAskClientsToRetry(t *testing.T) {
	holdOnlyConversionSlot(t)
	epub := buildTestEPUBWithImages(t, [][]byte{testPNGWithSize(t, 2, 3)})
	multipartRequest := func(path string) *http.Request {
		req := newMultipartRequest(t, epub)
		req.URL.Path = path
		req.Header.Set("Sec-Fetch-Site", "same-origin")
		return req
	}
	jsonRequest := func(path string) *http.Request {
		return conversionRequest(t, path, "application/json", strings.NewReader(`{}`))
	}
	for _, tc := range []struct {
		name    string
		handler http.Handler
		req     *http.Request
	}{
		{"JSON build", Build, jsonRequest("/api/build")},
		{"multipart build", Build, multipartRequest("/api/build")},
		{"JSON extract", Extract, jsonRequest("/api/extract")},
		{"multipart extract", Extract, multipartRequest("/api/extract")},
		{"JSON inspect", Inspect, jsonRequest("/api/v1/inspect")},
		{"multipart inspect", Inspect, multipartRequest("/api/v1/inspect")},
		{"JSON selection", ExtractSelection, jsonRequest("/api/v1/uploads/download")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			tc.handler.ServeHTTP(rec, tc.req)
			if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != conversionRetryAfter ||
				decodeErrorResponse(t, rec).Code != "conversion_busy" {
				t.Fatalf("busy conversion returned %d %q %s", rec.Code, rec.Header().Get("Retry-After"), rec.Body.String())
			}
		})
	}
}

func TestStalledConversionBodyReleasesConnection(t *testing.T) {
	t.Setenv("EPUB_WEB_REQUEST_TIMEOUT", "100ms")
	for _, tc := range []struct {
		name        string
		contentType string
	}{
		{"JSON", "application/json"},
		{"multipart", "multipart/form-data; boundary=stalled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(Extract)
			t.Cleanup(server.Close)
			conn, err := net.Dial("tcp", server.Listener.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = conn.Close() })
			if err := conn.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
				t.Fatal(err)
			}
			if _, err := fmt.Fprintf(conn, "POST /api/extract HTTP/1.1\r\nHost: %s\r\nContent-Type: %s\r\n"+
				"Content-Length: 4096\r\nSec-Fetch-Site: same-origin\r\n\r\n{", server.Listener.Addr(), tc.contentType); err != nil {
				t.Fatal(err)
			}
			reader := bufio.NewReader(conn)
			res, err := http.ReadResponse(reader, nil)
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			if res.StatusCode != http.StatusGatewayTimeout {
				t.Fatalf("stalled body returned %d", res.StatusCode)
			}
			// The read deadline fails the stalled read, so the server
			// closes the connection instead of waiting for the client.
			if _, err := io.ReadAll(reader); err != nil {
				t.Fatalf("connection stayed open after the deadline: %v", err)
			}
		})
	}
}

// deadlineBody fails the way a request body does when the socket read
// deadline expires before the request context notices.
type deadlineBody struct{}

func (deadlineBody) Read([]byte) (int, error) {
	return 0, &net.OpError{Op: "read", Net: "tcp", Err: os.ErrDeadlineExceeded}
}

func TestObjectConversionReportsReadDeadlineAsTimeout(t *testing.T) {
	rec := httptest.NewRecorder()
	Build.ServeHTTP(rec, conversionRequest(t, "/api/build", "application/json", deadlineBody{}))
	if rec.Code != http.StatusGatewayTimeout || decodeErrorResponse(t, rec).Code != "request_timeout" {
		t.Fatalf("read deadline returned %d %s", rec.Code, rec.Body.String())
	}
}
