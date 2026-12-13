package upload

import (
	"bytes"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func TestConversionVerifiesInputsAndRejectsDuplicateWork(t *testing.T) {
	store := newTestStore(t)
	service := testSession(store)
	projectID := uuid.New()
	file := File{ID: uuid.New(), Name: "page.png", Size: 3}
	ids := []uuid.UUID{file.ID}
	if _, err := service.Sign(t.Context(), projectID, Build, []File{file}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Begin(t.Context(), projectID, ids, Build); !errors.Is(err, ErrPending) {
		t.Fatalf("unconfirmed upload was accepted for conversion: %v", err)
	}
	key, err := service.inputKey(projectID, file.ID)
	if err != nil {
		t.Fatal(err)
	}
	store.objects[key] = []byte("png")
	if _, err := service.Confirm(t.Context(), projectID, ids); err != nil {
		t.Fatal(err)
	}

	conversion, err := service.Begin(t.Context(), projectID, ids, Build)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Begin(t.Context(), projectID, ids, Build); !errors.Is(err, ErrBusy) {
		t.Fatalf("concurrent conversion was accepted: %v", err)
	}
	var contents bytes.Buffer
	if err := conversion.Copy(t.Context(), &contents, conversion.Inputs[0]); err != nil || contents.String() != "png" {
		t.Fatalf("confirmed object was not copied: %v", err)
	}
	store.objects[key] = []byte("longer")
	if err := conversion.Copy(t.Context(), &contents, conversion.Inputs[0]); err == nil {
		t.Fatal("incorrect download size was accepted")
	}
	conversion.End(t.Context())
	retry, err := service.Begin(t.Context(), projectID, ids, Build)
	if err != nil {
		t.Fatalf("released conversion could not be retried: %v", err)
	}
	retry.End(t.Context())
}
