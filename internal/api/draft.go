package api

import (
	"net/http"

	"github.com/publira/epub-web/internal/upload"
)

var (
	ReadDraft    = uploadHandler(readDraft)
	SaveDraft    = uploadHandler(saveDraft)
	DiscardDraft = uploadHandler(discardDraft)
)

func readDraft(w http.ResponseWriter, r *http.Request, service upload.Service) error {
	var request struct {
		Resume *upload.DraftVersion `json:"resume"`
	}
	if err := readUploadJSON(w, r, &request); err != nil {
		return err
	}
	if request.Resume != nil {
		result, err := service.RestoreDraft(r.Context(), *request.Resume)
		if err != nil {
			return err
		}
		return writeUploadJSON(w, result)
	}
	result, err := service.ReadDraft(r.Context())
	if err != nil {
		return err
	}
	return writeUploadJSON(w, result)
}

func saveDraft(w http.ResponseWriter, r *http.Request, service upload.Service) error {
	var request struct {
		upload.DraftVersion
		Document *upload.DraftDocument `json:"document"`
	}
	if err := readLimitedUploadJSON(w, r, &request, upload.MaxDraftBytes); err != nil {
		return err
	}
	result, err := service.SaveDraft(r.Context(), request.DraftVersion, request.Document)
	if err != nil {
		return err
	}
	return writeUploadJSON(w, result)
}

func discardDraft(w http.ResponseWriter, r *http.Request, service upload.Service) error {
	var version upload.DraftVersion
	if err := readUploadJSON(w, r, &version); err != nil {
		return err
	}
	result, err := service.DiscardDraft(r.Context(), version)
	if err != nil {
		return err
	}
	return writeUploadJSON(w, result)
}
