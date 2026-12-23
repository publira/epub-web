// Package epubcheck validates generated EPUBs in tests with EPUBCheck.
package epubcheck

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// Validate fails the test when EPUBCheck reports an error or a warning for the
// EPUB in data. Without epubcheck on PATH, it skips the test, or fails it in CI.
func Validate(t testing.TB, data []byte) {
	t.Helper()
	checker, err := exec.LookPath("epubcheck")
	if err != nil {
		if os.Getenv("CI") != "" {
			t.Fatalf("EPUBCheck is required in CI: %v", err)
		}
		t.Skipf("EPUBCheck is not available: %v", err)
	}
	filename := filepath.Join(t.TempDir(), "book.epub")
	if err := os.WriteFile(filename, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.CommandContext(t.Context(), checker, "--failonwarnings", filename).CombinedOutput(); err != nil {
		t.Fatalf("EPUBCheck: %v\n%s", err, out)
	}
}
