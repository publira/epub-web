package route

import (
	"net/http"

	"github.com/publira/epub-web/internal/api"
)

func POST(w http.ResponseWriter, r *http.Request) {
	api.DiscardUploads.ServeHTTP(w, r)
}
