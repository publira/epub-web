package upload

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
	"uuid"
)

func TestSessionCookie(t *testing.T) {
	now := time.Now().Truncate(time.Second)
	secret := make([]byte, 32)
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()
	ensureCookie(rec, req, secret, now, time.Minute)
	response := rec.Result()
	defer func() { _ = response.Body.Close() }()
	cookies := response.Cookies()
	if len(cookies) != 1 {
		t.Fatal("first visit should create one session cookie")
	}
	cookie := cookies[0]
	if url.QueryEscape(cookie.Value) != cookie.Value {
		t.Fatal("serializing the cookie again would change the signed value")
	}
	if !cookie.Secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" {
		t.Fatal("session cookie lacks required attributes")
	}
	req.AddCookie(cookie)
	session, err := readSession(req, secret, now)
	if err != nil {
		t.Fatal(err)
	}
	if session.ID[6]>>4 != 4 || session.ID[8]>>6 != 0b10 {
		t.Fatalf("session ID %s is not an RFC 9562 version 4 UUID", session.ID)
	}
	if _, err := readSession(req, secret, now.Add(time.Minute)); !errors.Is(err, ErrSession) {
		t.Fatal("expired session was accepted")
	}
	tampered := httptest.NewRequest(http.MethodPost, "/api/v1/uploads", nil)
	cookie.Value += "x"
	tampered.AddCookie(cookie)
	if _, err := readSession(tampered, secret, now); !errors.Is(err, ErrSession) {
		t.Fatal("tampered session was accepted")
	}
}

func TestReadExistingSessionCookie(t *testing.T) {
	expires := time.Unix(1797681600, 0)
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(&http.Cookie{
		Name:  cookieName,
		Value: "f81d4fae-7dec-41d0-a765-00a0c91e6bf6~1797681600.biCakLeTEAGXNBgxVnK1fEwKF-tr4gvCYoWBfjtPSD8",
	})
	wantID := uuid.MustParse("f81d4fae-7dec-41d0-a765-00a0c91e6bf6")
	session, err := readSession(req, make([]byte, 32), expires.Add(-time.Second))
	if err != nil || session.ID != wantID || !session.Expires.Equal(expires) {
		t.Fatalf("session = %+v, %v, want ID %s and expiry %s", session, err, wantID, expires)
	}
}
