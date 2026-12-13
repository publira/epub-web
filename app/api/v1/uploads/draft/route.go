package route

import (
	"net/http"

	"github.com/publira/epub-web/internal/api"
)

func POST(w http.ResponseWriter, r *http.Request) {
	api.ReadDraft.ServeHTTP(w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	api.SaveDraft.ServeHTTP(w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	api.DiscardDraft.ServeHTTP(w, r)
}
