package upload

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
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
	if _, err := readSession(req, secret, now); err != nil {
		t.Fatal(err)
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
