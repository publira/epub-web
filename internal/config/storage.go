package config

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultStoragePresignTTL = 15 * time.Minute
	DefaultStorageRetention  = 24 * time.Hour
	MaxStoragePresignTTL     = 7 * 24 * time.Hour
)

var (
	s3BucketName   = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	gcsBucketName  = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$`)
	gcsSignerEmail = regexp.MustCompile(`^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9.-]+$`)
)

type S3Settings struct {
	Bucket          string
	Endpoint        string
	Region          string
	AccessKeyID     string
	SecretAccessKey string
	SessionToken    string
	PathStyle       bool
	PresignTTL      time.Duration
	Retention       time.Duration
}

// S3 reads the optional object storage configuration. Invalid durations use
// their defaults. Once any storage setting is present, the remaining storage
// configuration must be valid.
func S3() (S3Settings, error) {
	settings := S3Settings{
		Bucket:          os.Getenv("EPUB_WEB_S3_BUCKET"),
		Endpoint:        os.Getenv("EPUB_WEB_S3_ENDPOINT"),
		Region:          os.Getenv("EPUB_WEB_S3_REGION"),
		AccessKeyID:     os.Getenv("EPUB_WEB_S3_ACCESS_KEY_ID"),
		SecretAccessKey: os.Getenv("EPUB_WEB_S3_SECRET_ACCESS_KEY"),
		SessionToken:    os.Getenv("EPUB_WEB_S3_SESSION_TOKEN"),
	}

	pathStyle := os.Getenv("EPUB_WEB_S3_PATH_STYLE")
	presignTTL := os.Getenv("EPUB_WEB_S3_PRESIGN_TTL")
	retention := os.Getenv("EPUB_WEB_S3_RETENTION")
	if settings == (S3Settings{}) && pathStyle == "" && presignTTL == "" && retention == "" {
		return settings, nil
	}

	if !s3BucketName.MatchString(settings.Bucket) {
		return S3Settings{}, fmt.Errorf("EPUB_WEB_S3_BUCKET must name an S3 bucket")
	}
	if settings.Endpoint != "" {
		u, err := url.Parse(settings.Endpoint)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
			u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
			return S3Settings{}, fmt.Errorf("EPUB_WEB_S3_ENDPOINT must be an HTTP(S) URL without credentials, query, or fragment")
		}
	}
	if (settings.AccessKeyID == "") != (settings.SecretAccessKey == "") ||
		(settings.AccessKeyID == "" && settings.SessionToken != "") {
		return S3Settings{}, fmt.Errorf("EPUB_WEB_S3_ACCESS_KEY_ID and EPUB_WEB_S3_SECRET_ACCESS_KEY must be set together")
	}
	if pathStyle != "" {
		var err error
		settings.PathStyle, err = strconv.ParseBool(pathStyle)
		if err != nil {
			return S3Settings{}, fmt.Errorf("EPUB_WEB_S3_PATH_STYLE must be a boolean")
		}
	}

	settings.PresignTTL = storagePresignTTL(presignTTL)
	settings.Retention = storageDuration(retention, DefaultStorageRetention)
	return settings, nil
}

type GCSSettings struct {
	Bucket      string
	SignerEmail string
	PresignTTL  time.Duration
	Retention   time.Duration
}

func GCSBucket() string {
	return os.Getenv("EPUB_WEB_GCS_BUCKET")
}

// GCS reads configuration for a Cloud Storage bucket when one is selected.
func GCS() (GCSSettings, error) {
	bucket := GCSBucket()
	if bucket == "" {
		return GCSSettings{}, nil
	}
	if !gcsBucketName.MatchString(bucket) {
		return GCSSettings{}, fmt.Errorf("EPUB_WEB_GCS_BUCKET must name a Cloud Storage bucket")
	}
	for component := range strings.SplitSeq(bucket, ".") {
		if len(component) == 0 || len(component) > 63 {
			return GCSSettings{}, fmt.Errorf("EPUB_WEB_GCS_BUCKET must name a Cloud Storage bucket")
		}
	}
	signer := os.Getenv("EPUB_WEB_GCS_SIGNER_EMAIL")
	if !gcsSignerEmail.MatchString(signer) {
		return GCSSettings{}, fmt.Errorf("EPUB_WEB_GCS_SIGNER_EMAIL must name a signing service account")
	}
	return GCSSettings{
		Bucket: bucket, SignerEmail: signer,
		PresignTTL: storagePresignTTL(os.Getenv("EPUB_WEB_GCS_PRESIGN_TTL")),
		Retention:  storageDuration(os.Getenv("EPUB_WEB_GCS_RETENTION"), DefaultStorageRetention),
	}, nil
}

func StorageRetention() (time.Duration, error) {
	if GCSBucket() != "" {
		settings, err := GCS()
		return settings.Retention, err
	}
	settings, err := S3()
	return settings.Retention, err
}

func storagePresignTTL(value string) time.Duration {
	duration := storageDuration(value, DefaultStoragePresignTTL)
	if duration > MaxStoragePresignTTL {
		return DefaultStoragePresignTTL
	}
	return duration
}

func storageDuration(value string, fallback time.Duration) time.Duration {
	duration, err := time.ParseDuration(value)
	if err != nil || duration < time.Second || duration%time.Second != 0 {
		return fallback
	}
	return duration
}

// UploadSessionSecret enables direct uploads when a private bucket is configured.
// All replicas must use the same randomly generated key.
func UploadSessionSecret() []byte {
	if GCSBucket() == "" && os.Getenv("EPUB_WEB_S3_BUCKET") == "" {
		return nil
	}
	value := os.Getenv("EPUB_WEB_UPLOAD_SESSION_SECRET")
	key, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || len(key) < 32 || strings.ContainsAny(value, "\r\n") {
		return nil
	}
	return key
}

// StorageEncryptionKeys are the master keys that protect Build images uploaded
// to temporary storage, from the comma-separated keys in
// EPUB_WEB_STORAGE_ENCRYPTION_KEY. The first encrypts new projects, and the
// others only open projects that they already protect. Unset, uploads are not
// encrypted. A malformed value is an error rather than a fallback, since
// falling back would store images without the protection the operator set.
func StorageEncryptionKeys() ([][]byte, error) {
	value := os.Getenv("EPUB_WEB_STORAGE_ENCRYPTION_KEY")
	if value == "" {
		return nil, nil
	}
	var keys [][]byte
	for encoded := range strings.SplitSeq(value, ",") {
		key, err := base64.RawURLEncoding.DecodeString(encoded)
		if err != nil || len(key) < 32 || strings.ContainsAny(encoded, "\r\n") {
			return nil, fmt.Errorf("EPUB_WEB_STORAGE_ENCRYPTION_KEY must list keys of at least 32 bytes in unpadded Base64url")
		}
		keys = append(keys, key)
	}
	return keys, nil
}
