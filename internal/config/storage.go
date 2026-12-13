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
	DefaultS3PresignTTL = 15 * time.Minute
	DefaultS3Retention  = 24 * time.Hour
	MaxS3PresignTTL     = 7 * 24 * time.Hour
)

var s3BucketName = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)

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

	settings.PresignTTL = s3Duration(presignTTL, DefaultS3PresignTTL)
	if settings.PresignTTL > MaxS3PresignTTL {
		settings.PresignTTL = DefaultS3PresignTTL
	}
	settings.Retention = s3Duration(retention, DefaultS3Retention)
	return settings, nil
}

func s3Duration(value string, fallback time.Duration) time.Duration {
	duration, err := time.ParseDuration(value)
	if err != nil || duration < time.Second || duration%time.Second != 0 {
		return fallback
	}
	return duration
}

// UploadSessionSecret enables direct uploads when a private bucket is configured.
// All replicas must use the same randomly generated key.
func UploadSessionSecret() []byte {
	if os.Getenv("EPUB_WEB_S3_BUCKET") == "" {
		return nil
	}
	value := os.Getenv("EPUB_WEB_UPLOAD_SESSION_SECRET")
	key, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || len(key) < 32 || strings.ContainsAny(value, "\r\n") {
		return nil
	}
	return key
}
