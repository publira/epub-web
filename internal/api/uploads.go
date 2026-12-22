package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"time"
	"uuid"

	"github.com/publira/epub-web/internal/config"
	"github.com/publira/epub-web/internal/storage"
	"github.com/publira/epub-web/internal/upload"
)

var (
	SignUploads    = uploadHandler(signUploads)
	RenewUploads   = uploadHandler(renewUploads)
	ConfirmUploads = uploadHandler(confirmUploads)
	DiscardUploads = uploadHandler(discardUploads)
	UploadKey      = uploadHandler(uploadKey)
)

const uploadJSONLimit = 48 << 10

// Bound local work while shared admission and request quotas guard the bucket.
var uploadSlots = make(chan struct{}, 32)

type uploadRefs struct {
	Project uuid.UUID   `json:"project"`
	Assets  []uuid.UUID `json:"assets"`
}

func isJSON(r *http.Request) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return err == nil && media == "application/json"
}

func readUploadJSON(w http.ResponseWriter, r *http.Request, dest any) error {
	return readLimitedUploadJSON(w, r, dest, uploadJSONLimit)
}

func readLimitedUploadJSON(w http.ResponseWriter, r *http.Request, dest any, limit int64) error {
	if !isJSON(r) {
		return upload.ErrInvalid
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		return bodyReadError(r, err)
	}
	if err := dec.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
		return bodyReadError(r, err)
	}
	return nil
}

// bodyReadError classifies a failure to read or decode the request body: a
// read its deadline interrupted is a timeout, anything else invalid input.
func bodyReadError(r *http.Request, err error) error {
	if err != nil && timedOut(r.Context(), err) {
		return context.DeadlineExceeded
	}
	return upload.ErrInvalid
}

func writeUploadJSON(w http.ResponseWriter, result any) error {
	w.Header().Set("Content-Type", "application/json")
	return json.NewEncoder(w).Encode(result)
}

func directRequest(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "private, no-store")
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true // The outer middleware already requires a same-origin Fetch Metadata header.
	}
	parsed, err := url.Parse(origin)
	if err != nil || !strings.EqualFold(parsed.Host, r.Host) ||
		(parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.User != nil ||
		parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		writeJSONError(w, http.StatusForbidden, "forbidden", "Only same-origin requests are allowed.")
		return false
	}
	return true
}

func uploadHandler(handle func(http.ResponseWriter, *http.Request, upload.Service) error) http.Handler {
	return withLog(withFetchSiteCheck(withTimeout(func(w http.ResponseWriter, r *http.Request) {
		if !directRequest(w, r) {
			return
		}
		if !isJSON(r) {
			writeUploadError(w, upload.ErrInvalid)
			return
		}
		select {
		case uploadSlots <- struct{}{}:
			defer func() { <-uploadSlots }()
		default:
			writeUploadError(w, upload.ErrRate)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		r = r.WithContext(ctx)
		s, err := uploadService(r)
		if err == nil {
			err = handle(w, r, s)
		}
		if err != nil {
			writeUploadError(w, err)
		}
	})))
}

var errUploadUnavailable = errors.New("direct uploads are unavailable")

func uploadService(r *http.Request) (upload.Service, error) {
	secret := config.UploadSessionSecret()
	if len(secret) == 0 {
		return upload.Service{}, errUploadUnavailable
	}
	session, err := upload.ReadSession(r)
	if err != nil {
		return upload.Service{}, err
	}
	store, err := storage.FromEnvironment(r.Context())
	if err != nil {
		return upload.Service{}, err
	}
	if store == nil {
		return upload.Service{}, errUploadUnavailable
	}
	return upload.New(store, session, uploadClient(r, config.TrustedProxies(), secret)), nil
}

func writeUploadError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, upload.ErrInvalid):
		_ = writeHandledRequestError(w, newBadRequestError("invalid_upload_request", "Invalid upload request.", err))
	case errors.Is(err, upload.ErrSession), errors.Is(err, storage.ErrExpired):
		writeJSONError(w, http.StatusUnauthorized, "upload_session_expired", "The upload session has expired.")
	case errors.Is(err, upload.ErrMissing), errors.Is(err, storage.ErrNotFound):
		writeJSONError(w, http.StatusNotFound, "upload_not_found", "The temporary upload could not be found.")
	case errors.Is(err, upload.ErrPending), errors.Is(err, storage.ErrAlreadyExists):
		writeJSONError(w, http.StatusConflict, "upload_incomplete", "One or more uploads could not be verified.")
	case errors.Is(err, upload.ErrDecrypt):
		slog.LogAttrs(context.Background(), slog.LevelWarn, "encrypted upload rejected", operationErrorAttrs("decrypt_upload", "authentication_failed", err)...)
		writeJSONError(w, http.StatusConflict, "upload_decryption_failed", "An encrypted upload could not be verified.")
	case errors.Is(err, upload.ErrKey):
		slog.LogAttrs(context.Background(), slog.LevelError, "upload encryption key unavailable", operationErrorAttrs("decrypt_upload", "encryption_key_unavailable", err)...)
		writeJSONError(w, http.StatusServiceUnavailable, "upload_key_unavailable", "The key for the encrypted uploads is unavailable.")
	case errors.Is(err, upload.ErrDraftConflict):
		writeJSONError(w, http.StatusConflict, "draft_conflict", "The saved draft has changed.")
	case errors.Is(err, errConversionBusy):
		w.Header().Set("Retry-After", conversionRetryAfter)
		writeJSONError(w, http.StatusServiceUnavailable, "conversion_busy", "The server is busy with other conversions. Try again.")
	case errors.Is(err, upload.ErrBusy):
		writeJSONError(w, http.StatusConflict, "upload_busy", "The upload project is busy. Try again.")
	case errors.Is(err, upload.ErrRequests):
		writeJSONError(w, http.StatusTooManyRequests, "upload_request_limit", "The upload session request limit has been reached.")
	case errors.Is(err, upload.ErrRate):
		writeJSONError(w, http.StatusTooManyRequests, "upload_rate_limit", "Too many upload requests.")
	case errors.Is(err, upload.ErrProjects):
		writeJSONError(w, http.StatusRequestEntityTooLarge, "upload_project_limit", "The upload session project limit has been reached.")
	case errors.Is(err, upload.ErrQuota):
		writeJSONError(w, http.StatusRequestEntityTooLarge, "upload_quota_exceeded", "The temporary upload allowance has been exhausted.")
	case errors.Is(err, upload.ErrTotalSize):
		writeJSONError(w, http.StatusRequestEntityTooLarge, "request_too_large", "Request too large.")
	case errors.Is(err, upload.ErrPages):
		_ = writeHandledRequestError(w, newBadRequestError("page_limit_exceeded", "Page limit exceeded.", err))
	case errors.Is(err, upload.ErrAssetSize):
		_ = writeHandledRequestError(w, newBadRequestError("asset_size_limit_exceeded", "Asset size limit exceeded.", err))
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, context.Canceled):
		slog.LogAttrs(context.Background(), slog.LevelWarn, "temporary upload interrupted", operationErrorAttrs("temporary_upload", "interrupted", err)...)
		_ = writeHandledRequestError(w, newRequestTimeoutError(err))
	default:
		fallback := "upload_failure"
		if errors.Is(err, errUploadUnavailable) {
			fallback = "not_configured"
		}
		slog.LogAttrs(context.Background(), slog.LevelError, "temporary upload failed", operationErrorAttrs("temporary_upload", fallback, err)...)
		writeJSONError(w, http.StatusServiceUnavailable, "upload_unavailable", "Temporary uploads are unavailable.")
	}
}

func signUploads(w http.ResponseWriter, r *http.Request, s upload.Service) error {
	var request struct {
		Project uuid.UUID     `json:"project"`
		Mode    upload.Mode   `json:"mode"`
		Files   []upload.File `json:"files"`
	}
	if err := readUploadJSON(w, r, &request); err != nil {
		return err
	}
	grants, err := s.Sign(r.Context(), request.Project, request.Mode, request.Files)
	if err != nil {
		return err
	}
	return writeUploadJSON(w, grants)
}

func renewUploads(w http.ResponseWriter, r *http.Request, s upload.Service) error {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		return err
	}
	grants, err := s.Renew(r.Context(), request.Project, request.Assets)
	if err != nil {
		return err
	}
	return writeUploadJSON(w, grants)
}

func confirmUploads(w http.ResponseWriter, r *http.Request, s upload.Service) error {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		return err
	}
	confirmed, err := s.Confirm(r.Context(), request.Project, request.Assets)
	if err != nil {
		return err
	}
	return writeUploadJSON(w, confirmed)
}

// uploadKey releases a project key only to the session that owns the project.
// The response is never cached, and no URL, log or manifest carries the key.
func uploadKey(w http.ResponseWriter, r *http.Request, s upload.Service) error {
	var request struct {
		Project uuid.UUID `json:"project"`
	}
	if err := readUploadJSON(w, r, &request); err != nil {
		return err
	}
	key, err := s.InputKey(r.Context(), request.Project)
	if err != nil {
		return err
	}
	return writeUploadJSON(w, key)
}

func discardUploads(w http.ResponseWriter, r *http.Request, s upload.Service) error {
	var request uploadRefs
	if err := readUploadJSON(w, r, &request); err != nil {
		return err
	}
	if err := s.Discard(r.Context(), request.Project, request.Assets); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}
