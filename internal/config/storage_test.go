package config

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func clearStorageEnv(t *testing.T) {
	t.Helper()
	for _, name := range []string{
		"EPUB_WEB_S3_BUCKET", "EPUB_WEB_S3_ENDPOINT", "EPUB_WEB_S3_REGION",
		"EPUB_WEB_S3_ACCESS_KEY_ID", "EPUB_WEB_S3_SECRET_ACCESS_KEY", "EPUB_WEB_S3_SESSION_TOKEN",
		"EPUB_WEB_S3_PATH_STYLE", "EPUB_WEB_S3_PRESIGN_TTL", "EPUB_WEB_S3_RETENTION",
		"EPUB_WEB_GCS_BUCKET", "EPUB_WEB_GCS_SIGNER_EMAIL", "EPUB_WEB_GCS_PRESIGN_TTL", "EPUB_WEB_GCS_RETENTION",
	} {
		t.Setenv(name, "")
	}
}

func TestS3(t *testing.T) {
	clearStorageEnv(t)

	if settings, err := S3(); err != nil || settings != (S3Settings{}) {
		t.Fatal("storage should be disabled with no settings")
	}
	t.Setenv("EPUB_WEB_S3_BUCKET", "temporary-books")
	settings, err := S3()
	if err != nil {
		t.Fatal(err)
	}
	if settings.Bucket != "temporary-books" || settings.PathStyle ||
		settings.PresignTTL != 15*time.Minute || settings.Retention != 24*time.Hour {
		t.Fatal("unexpected default storage settings")
	}

	t.Setenv("EPUB_WEB_S3_REGION", "auto")
	t.Setenv("EPUB_WEB_S3_ENDPOINT", "https://example.r2.cloudflarestorage.com")
	t.Setenv("EPUB_WEB_S3_PATH_STYLE", "true")
	t.Setenv("EPUB_WEB_S3_ACCESS_KEY_ID", "test-key")
	t.Setenv("EPUB_WEB_S3_SECRET_ACCESS_KEY", "test-secret")
	t.Setenv("EPUB_WEB_S3_SESSION_TOKEN", "test-token")
	t.Setenv("EPUB_WEB_S3_PRESIGN_TTL", "5m")
	t.Setenv("EPUB_WEB_S3_RETENTION", "48h")

	want := S3Settings{
		Bucket: "temporary-books", Region: "auto", Endpoint: "https://example.r2.cloudflarestorage.com", PathStyle: true,
		AccessKeyID: "test-key", SecretAccessKey: "test-secret", SessionToken: "test-token",
		PresignTTL: 5 * time.Minute, Retention: 48 * time.Hour,
	}
	if got, err := S3(); err != nil || got != want {
		t.Fatal("valid custom storage settings were not loaded")
	}
}

func TestInvalidS3Configuration(t *testing.T) {
	clearStorageEnv(t)
	t.Setenv("EPUB_WEB_S3_BUCKET", "temporary-books")
	for _, test := range []struct {
		name     string
		variable string
		value    string
		want     string
	}{
		{"missing bucket", "EPUB_WEB_S3_BUCKET", "", "BUCKET"},
		{"invalid bucket", "EPUB_WEB_S3_BUCKET", "bucket/path", "BUCKET"},
		{"relative endpoint", "EPUB_WEB_S3_ENDPOINT", "objects.example.com", "ENDPOINT"},
		{"endpoint credentials", "EPUB_WEB_S3_ENDPOINT", "https://user:private-data@example.com", "ENDPOINT"},
		{"endpoint query", "EPUB_WEB_S3_ENDPOINT", "https://example.com/?secret=private-data", "ENDPOINT"},
		{"partial credentials", "EPUB_WEB_S3_ACCESS_KEY_ID", "private-data", "ACCESS_KEY_ID"},
		{"orphaned session token", "EPUB_WEB_S3_SESSION_TOKEN", "private-data", "ACCESS_KEY_ID"},
		{"invalid path style", "EPUB_WEB_S3_PATH_STYLE", "enabled", "PATH_STYLE"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("EPUB_WEB_S3_REGION", "auto")
			t.Setenv(test.variable, test.value)
			settings, err := S3()
			if err == nil || !strings.Contains(err.Error(), test.want) || strings.Contains(err.Error(), "private-data") ||
				settings != (S3Settings{}) {
				t.Fatal("expected a configuration error that identifies the setting without its value")
			}
		})
	}
}

func TestInvalidS3DurationsUseDefaults(t *testing.T) {
	clearStorageEnv(t)
	t.Setenv("EPUB_WEB_S3_BUCKET", "temporary-books")
	for _, test := range []struct {
		name      string
		presign   string
		retention string
	}{
		{"malformed", "soon", "tomorrow"},
		{"zero", "0s", "0s"},
		{"fractional", "1.5s", "1.5s"},
		{"negative", "-1m", "-1h"},
		{"signature lifetime above S3 limit", "169h", "24h"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("EPUB_WEB_S3_PRESIGN_TTL", test.presign)
			t.Setenv("EPUB_WEB_S3_RETENTION", test.retention)
			settings, err := S3()
			if err != nil {
				t.Fatal(err)
			}
			if settings.Bucket != "temporary-books" || settings.PresignTTL != DefaultStoragePresignTTL ||
				settings.Retention != DefaultStorageRetention {
				t.Fatal("invalid durations did not default while keeping storage configured")
			}
		})
	}
}

func TestUploadSessionSecret(t *testing.T) {
	clearStorageEnv(t)
	const name = "EPUB_WEB_UPLOAD_SESSION_SECRET"
	for _, provider := range []string{"EPUB_WEB_S3_BUCKET", "EPUB_WEB_GCS_BUCKET"} {
		t.Run(provider, func(t *testing.T) {
			t.Setenv(provider, "temporary-books")
			for _, c := range loadCases(t)[name] {
				t.Run(caseName(c), func(t *testing.T) {
					var want bool
					if err := json.Unmarshal(c.Want, &want); err != nil {
						t.Fatal(err)
					}
					setEnv(t, name, c.Env)
					if got := len(UploadSessionSecret()) > 0; got != want {
						t.Fatalf("direct upload availability: got %v, want %v", got, want)
					}
				})
			}
		})
	}
	t.Setenv(name, strings.Repeat("A", 43))
	if UploadSessionSecret() != nil {
		t.Fatal("direct uploads require a bucket")
	}
}

func TestStorageEncryptionKeys(t *testing.T) {
	first, second := strings.Repeat("A", 43), strings.Repeat("B", 42)+"A"
	for _, tc := range []struct {
		env  string
		want int
		ok   bool
	}{
		{"", 0, true},
		{first, 1, true},
		{first + "," + second, 2, true},
		{"not-a-key", 0, false},
		{strings.Repeat("A", 42), 0, false},
		{first + "=", 0, false},
		{first + "\n", 0, false},
		{first + ",", 0, false},
		{first + ", " + second, 0, false},
	} {
		t.Setenv("EPUB_WEB_STORAGE_ENCRYPTION_KEY", tc.env)
		keys, err := StorageEncryptionKeys()
		if len(keys) != tc.want || (err == nil) != tc.ok {
			t.Errorf("%q: got %d keys, %v", tc.env, len(keys), err)
		}
		if err != nil && strings.Contains(err.Error(), first) {
			t.Errorf("%q: the error reveals a key", tc.env)
		}
	}
}

func TestGCSSettings(t *testing.T) {
	clearStorageEnv(t)
	t.Setenv("EPUB_WEB_GCS_BUCKET", "temporary-books.example")
	t.Setenv("EPUB_WEB_GCS_SIGNER_EMAIL", "storage@example.iam.gserviceaccount.com")
	t.Setenv("EPUB_WEB_GCS_PRESIGN_TTL", "169h")
	t.Setenv("EPUB_WEB_GCS_RETENTION", "48h")
	t.Setenv("EPUB_WEB_S3_BUCKET", "not/a/bucket")

	settings, err := GCS()
	if err != nil {
		t.Fatal(err)
	}
	if settings.Bucket != "temporary-books.example" ||
		settings.SignerEmail != "storage@example.iam.gserviceaccount.com" ||
		settings.PresignTTL != DefaultStoragePresignTTL || settings.Retention != 48*time.Hour {
		t.Fatalf("unexpected settings: %+v", settings)
	}
	if retention, err := StorageRetention(); err != nil || retention != settings.Retention {
		t.Fatalf("GCS session retention: %v, %v", retention, err)
	}
	t.Setenv("EPUB_WEB_GCS_SIGNER_EMAIL", "")
	if _, err := StorageRetention(); err == nil {
		t.Fatal("missing GCS signing identity accepted")
	}
}
