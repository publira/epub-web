// Package upload manages anonymous upload sessions and their temporary inputs.
package upload

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/publira/epub-web/internal/config"
)

const cookieName = "__Host-epub-web-upload"

var ErrSession = errors.New("upload session is missing or expired")

type Session struct {
	ID      uuid.UUID
	Expires time.Time
}

func readSession(r *http.Request, secret []byte, now time.Time) (Session, error) {
	cookie, err := r.Cookie(cookieName)
	if len(secret) == 0 || err != nil || len(cookie.Value) > 128 {
		return Session{}, ErrSession
	}
	data, signature, ok := strings.Cut(cookie.Value, ".")
	if !ok || !hmac.Equal([]byte(signature), []byte(sign(data, secret))) {
		return Session{}, ErrSession
	}
	idString, deadline, _ := strings.Cut(data, "~")
	id, idErr := uuid.Parse(idString)
	seconds, timeErr := strconv.ParseInt(deadline, 10, 64)
	expires := time.Unix(seconds, 0)
	if idErr != nil || timeErr != nil || !now.Before(expires) {
		return Session{}, ErrSession
	}
	return Session{ID: id, Expires: expires}, nil
}

func ReadSession(r *http.Request) (Session, error) {
	return readSession(r, config.UploadSessionSecret(), time.Now())
}

func sign(data string, secret []byte) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(data))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func ensureCookie(w http.ResponseWriter, r *http.Request, secret []byte, now time.Time, lifetime time.Duration) {
	if len(secret) == 0 {
		return
	}
	if _, err := readSession(r, secret, now); err == nil {
		return
	}
	id, err := uuid.NewRandom()
	if err != nil {
		return
	}
	expires := now.Add(lifetime).Truncate(time.Second)
	// Next.js can serialize these cookies again. Use URL-safe delimiters so
	// the browser sends the same signed value that the Go Proxy wrote.
	data := id.String() + "~" + strconv.FormatInt(expires.Unix(), 10)
	w.Header().Set("Cache-Control", "private, no-store")
	http.SetCookie(w, &http.Cookie{
		Name: cookieName, Value: data + "." + sign(data, secret),
		Path: "/", Expires: expires, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
}

// SetCookie issues a session on a full page visit. Projects initialize their
// shared metadata on demand when the visitor first requests upload URLs.
func SetCookie(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || r.Header.Get("RSC") != "" {
		return
	}
	secret := config.UploadSessionSecret()
	retention, err := config.StorageRetention()
	if err == nil {
		ensureCookie(w, r, secret, time.Now(), min(retention, 24*time.Hour))
	}
}
