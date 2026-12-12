package route

import (
	"net/http"

	"github.com/publira/epub-web/internal/api"
)

// POST builds a fixed-layout EPUB from the uploaded images.
func POST(w http.ResponseWriter, r *http.Request) {
	api.Build.ServeHTTP(w, r)
}
