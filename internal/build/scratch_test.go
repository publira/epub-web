package build

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
)

func TestBuildScratch(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	scratch := &buildScratch{ctx: ctx, limit: 4}
	defer scratch.close()

	if n, err := io.WriteString(scratch, "abc"); err != nil || n != 3 {
		t.Fatalf("wrote %d bytes: %v", n, err)
	}
	name := scratch.file.Name()
	if n, err := io.WriteString(scratch, "de"); n != 0 || !errors.Is(err, ErrScratchLimit) || scratch.size != 3 {
		t.Fatalf("over-limit write returned %d, %v with size %d", n, err, scratch.size)
	}
	reader := buildReader{ctx, scratch.file}
	var data [2]byte
	if n, err := reader.ReadAt(data[:], 1); err != nil || n != 2 || string(data[:]) != "bc" {
		t.Fatalf("read %d bytes (%q): %v", n, data, err)
	}

	cancel()
	if n, err := io.WriteString(scratch, "d"); n != 0 || !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled write returned %d, %v", n, err)
	}
	if n, err := reader.ReadAt(data[:], 0); n != 0 || !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled read returned %d, %v", n, err)
	}

	scratch.close()
	if _, err := os.Stat(name); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("scratch file should be removed, got %v", err)
	}
}

func TestBuildReaderAllowsActiveReads(t *testing.T) {
	reader := buildReader{t.Context(), strings.NewReader("input")}
	data, err := io.ReadAll(io.NewSectionReader(reader, 2, 3))
	if err != nil || string(data) != "put" {
		t.Fatalf("read %q: %v", data, err)
	}
}
