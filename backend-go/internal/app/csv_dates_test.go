package app

import (
	"os"
	"strings"
	"testing"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func TestCSVDatesAreNormalizedOnImportAndInStoredFiles(t *testing.T) {
	prevDir := DataDir
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir = prevDir })
	const header = "date,username,model,organization,quantity\n"
	stored := func() string {
		out := []string{}
		for _, r := range LoadAllCSVRecords(CSVTypeAI) {
			out = append(out, r["date"]+" "+r["username"]+" "+r["quantity"])
		}
		return strings.Join(out, "; ")
	}

	// Written by an older version: the same days in two formats.
	path := LatestCSVPath(CSVTypeAI)
	original := header + "2026-09-01,bob,GPT,acme,5\n2026/9/1,amy,GPT,acme,1\n2026/9/1,bob,GPT,acme,5\n2026/9/2,bob,GPT,acme,7\n2026-09-02,bob,GPT,acme,8\n"
	if err := jx.WriteFileAtomic(path, []byte(original)); err != nil {
		t.Fatal(err)
	}
	if got, want := stored(), "2026-09-01 amy 1; 2026-09-01 bob 5; 2026-09-02 bob 8"; got != want {
		t.Fatalf("repaired rows = %q, want %q", got, want)
	}
	if backup, err := os.ReadFile(strings.TrimSuffix(path, ".csv") + ".before-date-repair.bak"); err != nil || string(backup) != original {
		t.Errorf("backup = %q, %v", backup, err)
	}

	result := IngestCSVText(header + "2026/9/2,bob,GPT,acme,9\n2026/10/12,bob,GPT,acme,3\n")
	if r := jx.GetMap(result, "date_range"); r["start"] != "2026-09-02" || r["end"] != "2026-10-12" {
		t.Errorf("date range = %v", result)
	}
	want := "2026-09-01 amy 1; 2026-09-01 bob 5; 2026-09-02 bob 9; 2026-10-12 bob 3"
	if got := stored(); got != want {
		t.Errorf("rows = %q, want %q", got, want)
	}

	for _, value := range []string{"9/1/2026", "46266", "2026/13/1", "9/1/26"} {
		if r := IngestCSVText(header + value + ",bob,GPT,acme,1\n"); r["code"] != "unreadable_date" || r["value"] != value {
			t.Errorf("%s: %v, want unreadable_date", value, r)
		}
	}
	if got := stored(); got != want {
		t.Errorf("refused files changed the rows: %q", got)
	}
	for _, tc := range [][2]string{{"9/30/2026", "2026-09-01"}, {"30/9/2026", "2026-01-09"}} {
		other := map[string]string{"9/30/2026": "9/1/2026", "30/9/2026": "9/1/2026"}[tc[0]]
		if mapping, _ := csvISODates([]string{tc[0], other}); mapping[other] != tc[1] {
			t.Errorf("%s next to %s = %s, want %s", other, tc[0], mapping[other], tc[1])
		}
	}
}
