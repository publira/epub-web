package route

import (
	"net/http"

	"github.com/publira/epub-web/internal/api"
)

// POST returns the spine images of the uploaded EPUB as a ZIP archive.
func POST(w http.ResponseWriter, r *http.Request) {
	api.Extract.ServeHTTP(w, r)
}
