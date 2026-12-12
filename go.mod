module github.com/publira/epub-web

go 1.26.1

require (
	github.com/publira/epub v0.8.0
	golang.org/x/image v0.49.0
	golang.org/x/sync v0.25.0
)

require (
	github.com/google/uuid v1.6.0 // indirect
	nextjs.org/go v0.0.0
)

replace nextjs.org/go => ./node_modules/next/go
