package app

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
)

func TestSdkCachedCLIsNewestFirst(t *testing.T) {
	root := t.TempDir()
	t.Setenv("COPILOT_SDK_CLI_CACHE_DIR", root)
	name := "copilot"
	if runtime.GOOS == "windows" {
		name = "copilot.exe"
	}
	for _, v := range []string{"1.0.67", "1.0.87-0", "1.0.9", "1.0.83-5"} {
		if err := os.MkdirAll(filepath.Join(root, v), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, v, name), []byte("x"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// A version directory without the binary (an interrupted download) is skipped.
	if err := os.MkdirAll(filepath.Join(root, "1.0.93"), 0o755); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, p := range sdkCachedCLIs() {
		got = append(got, filepath.Base(filepath.Dir(p)))
	}
	want := []string{"1.0.87-0", "1.0.83-5", "1.0.67", "1.0.9"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("sdkCachedCLIs order = %v, want %v", got, want)
	}
}

func TestCliCandidatesHonorExplicitPath(t *testing.T) {
	t.Setenv("COPILOT_CLI_PATH", "/opt/copilot/copilot")
	if got := cliCandidates(); !reflect.DeepEqual(got, []string{"/opt/copilot/copilot"}) {
		t.Errorf("cliCandidates() = %v", got)
	}
}

func TestIsProtocolMismatch(t *testing.T) {
	err := errors.New("SDK protocol version mismatch: SDK supports versions 3-3, but server reports version 4.")
	if !isProtocolMismatch(err) || isProtocolMismatch(errors.New("authentication failed")) || isProtocolMismatch(nil) {
		t.Error("isProtocolMismatch misclassifies errors")
	}
}

func TestIsStaleHistoryError(t *testing.T) {
	if !isStaleHistoryError("Execution failed: 400 input item ID does not belong to this connection (Request ID: x)") {
		t.Error("stale history error not detected")
	}
	if isStaleHistoryError("Execution failed: 429 rate limited") {
		t.Error("unrelated error treated as stale history")
	}
}
