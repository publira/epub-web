package epubcheck

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// recorder keeps the outcome of Validate from ending the test that calls it.
type recorder struct {
	testing.TB
	outcome string
}

func (r *recorder) Fatal(...any) {
	r.outcome = "failed"
	runtime.Goexit()
}

func (r *recorder) Fatalf(string, ...any) {
	r.Fatal()
}

func (r *recorder) Skipf(string, ...any) {
	r.outcome = "skipped"
	runtime.Goexit()
}

func TestValidate(t *testing.T) {
	for _, test := range []struct {
		name, ci, script, want string
	}{
		{"missing locally", "", "", "skipped"},
		{"missing in CI", "true", "", "failed"},
		{"valid EPUB", "true", "#!/bin/sh\nexit 0\n", "passed"},
		{"invalid EPUB", "", "#!/bin/sh\nexit 1\n", "failed"},
	} {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			if test.script != "" {
				if err := os.WriteFile(filepath.Join(dir, "epubcheck"), []byte(test.script), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			t.Setenv("CI", test.ci)
			t.Setenv("PATH", dir)

			r := &recorder{TB: t}
			done := make(chan struct{})
			go func() {
				defer close(done)
				Validate(r, []byte("epub"))
				r.outcome = "passed"
			}()
			<-done
			if r.outcome != test.want {
				t.Fatalf("Validate %s, want %s", r.outcome, test.want)
			}
		})
	}
}
