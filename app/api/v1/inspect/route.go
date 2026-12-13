package route

import (
	"net/http"

	"github.com/publira/epub-web/internal/api"
)

// POST inspects an uploaded EPUB and returns its diagnostics.
func POST(w http.ResponseWriter, r *http.Request) {
	api.Inspect.ServeHTTP(w, r)
}
