package config

import (
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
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

// S3 reads the optional object storage configuration. Once any storage setting
// is present, an invalid or incomplete configuration is an error.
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

	var err error
	settings.PresignTTL, err = s3Duration("EPUB_WEB_S3_PRESIGN_TTL", presignTTL, DefaultS3PresignTTL)
	if err != nil {
		return S3Settings{}, err
	}
	if settings.PresignTTL > MaxS3PresignTTL {
		return S3Settings{}, fmt.Errorf("EPUB_WEB_S3_PRESIGN_TTL must be at most 7 days")
	}
	settings.Retention, err = s3Duration("EPUB_WEB_S3_RETENTION", retention, DefaultS3Retention)
	if err != nil {
		return S3Settings{}, err
	}
	return settings, nil
}

func s3Duration(name, value string, fallback time.Duration) (time.Duration, error) {
	if value == "" {
		return fallback, nil
	}
	duration, err := time.ParseDuration(value)
	if err != nil || duration < time.Second || duration%time.Second != 0 {
		return 0, fmt.Errorf("%s must be a positive duration in whole seconds", name)
	}
	return duration, nil
}
