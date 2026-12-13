package route

import (
	"net/http"

	"github.com/publira/epub-web/internal/api"
)

func GET(w http.ResponseWriter, r *http.Request) {
	api.ExtractDownload.ServeHTTP(w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	api.ExtractSelection.ServeHTTP(w, r)
}
